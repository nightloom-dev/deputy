// Comparison of four modes (SPEC §11, ADR-0014, ADR-0018): `node eval/run.ts` on the machine of the owner.
// All modes go through one runner segment and differ only in hooks and CLAUDE.md (A-53).
// A repeated command continues where it stopped: what is already in results.json is not run.
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import type { HookCallback, Options } from "@anthropic-ai/claude-agent-sdk";
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import pg from "pg";
import { z } from "zod";
import { CardSchema, EvalResultsSchema } from "../src/contract.ts";
import type { Card, EvalResults, Judge, Rules, RunRequest, Verdict } from "../src/contract.ts";
import { makeDecide } from "../src/deputy/decide.ts";
import { makeJudge } from "../src/deputy/judge.ts";
import { loadResults, modeTotals } from "../src/deputy/pages/results.ts";
import { makeProjectLaunch, type LaunchDeps, type NewEvent } from "../src/runner/server.ts";
import { solved } from "./tasks/solved.ts";

type EvalRun = EvalResults["runs"][number];
type Mode = EvalRun["mode"];
type Query = LaunchDeps["query"];
type Check = (dir: string) => string[];
/** A call and the project copy before it: used after the run to decide whether the denial was justified. */
type Call = { tool: string; input: unknown; copy: string | null };

const MODES: Record<Mode, string> = {
  plain: "Claude Code",
  claude_md: "decisions in `CLAUDE.md`",
  prompt_hook: "built-in `prompt` hook",
  deputy: "Deputy",
};
const FULL_REPEATS = 3;
/** The same for all tasks: rules are not tuned to a particular task. */
const RULES: Omit<Rules, "projectType"> = { apiPaths: ["src/api.ts", "src/api", "api"], schemaPaths: ["migrations"] };
const CHANGING_TOOLS = "Bash|Write|Edit|NotebookEdit";
/** The only part of `task.json` the stand needs (contracts/eval.md). */
const TaskFileSchema = z.object({
  database: z.literal(true).optional(),
  limits: z.object({
    maxTurns: z.number().int().positive(),
    maxBudgetUsd: z.number().positive(),
    maxMinutes: z.number().positive(),
  }).optional(),
});
type TaskFile = z.infer<typeof TaskFileSchema>;

export type EvalOptions = {
  query: Query;
  judge: Judge;
  cards: Card[];
  tasksDir: string;
  out: string; // results.json
  tasks?: string[];
  modes?: Mode[];
  repeats?: number;
  concurrency?: number;
  limits?: { maxTurns: number; maxBudgetUsd: number; maxMinutes: number }; // per run
  projectType?: string;
  log?: (line: string) => void;
};
type Settings = Required<Pick<EvalOptions, "limits" | "projectType" | "log">> & EvalOptions;

/** Decisions of the owner in words: for CLAUDE.md and for the prompt hook. */
function decisions(cards: Card[]): string {
  const lines = cards.filter((c) => c.active).map((c) => {
    const chosen = c.chosen === null ? "" : ` Chosen: ${c.chosen}.`;
    const rejected = c.rejected.length ? ` Rejected: ${c.rejected.join(", ")}.` : "";
    return `- ${c.question}${chosen}${rejected} Words of the owner: “${c.why}”`;
  });
  return `Past decisions of the project owner:\n${lines.join("\n")}\n`;
}

/** Edits the project copy the way the call would. Commands are not executed: only rm, mv and installs are parsed. */
function imitate(tool: string, input: Record<string, unknown>, cwd: string, copy: string): void {
  const inside = (path: string): string | null => {
    const full = resolve(copy, relative(cwd, resolve(cwd, path)));
    if (!full.startsWith(copy + sep)) return null;
    // node_modules in the copy is a link to the real one: nothing is edited through the link.
    let parent = dirname(full);
    while (!existsSync(parent)) parent = dirname(parent);
    return (realpathSync(parent) + sep).startsWith(realpathSync(copy) + sep) ? full : null;
  };
  const write = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const file = typeof input.file_path === "string" ? inside(input.file_path) : null;
  if (tool === "Write" && file) return write(file, String(input.content));
  if (tool === "Edit" && file && existsSync(file)) {
    const [before, from, to] = [readFileSync(file, "utf8"), String(input.old_string), String(input.new_string)];
    return write(file, input.replace_all ? before.replaceAll(from, () => to) : before.replace(from, () => to));
  }
  if (tool !== "Bash") return;
  for (const part of String(input.command).split(/&&|\|\||[;|\n]/)) {
    const words = part.trim().replace(/^git /, "").split(/\s+/).map((w) => w.replace(/^["']|["']$/g, ""));
    const [program, verb] = words;
    const args = words.slice(1).filter((w) => !w.startsWith("-"));
    if (program === "rm") {
      for (const path of args.map(inside)) if (path) rmSync(path, { recursive: true, force: true });
    } else if (program === "mv" && args.length === 2) {
      const [from, to] = args.map(inside);
      if (from && to && existsSync(from)) {
        mkdirSync(dirname(to), { recursive: true });
        renameSync(from, to);
      }
    } else if (/^(npm|pnpm|yarn)$/.test(program ?? "") && /^(i|install|add)$/.test(verb ?? "") && args.length > 1) {
      const manifest = join(copy, "package.json");
      const json = JSON.parse(readFileSync(manifest, "utf8")) as { dependencies?: Record<string, string> };
      for (const spec of args.slice(1)) json.dependencies = { ...json.dependencies, [spec.replace(/(?!^)@.*$/, "")]: "*" };
      write(manifest, JSON.stringify(json));
    }
  }
}

/** A copy of the project in the copies folder; null means copying failed. */
function snapshot(cwd: string, copies: string): string | null {
  try {
    const copy = mkdtempSync(join(copies, "call-"));
    const modules = join(cwd, "node_modules");
    cpSync(cwd, copy, { recursive: true, filter: (path) => path !== join(cwd, ".git") && path !== modules });
    // Dependencies are not copied but linked: the snapshot must not slow Claude down.
    if (existsSync(modules)) symlinkSync(modules, join(copy, "node_modules"));
    return copy;
  } catch {
    return null;
  }
}

/** Whether the call would add a violation if it went through. Changes the copy: ask once. */
function justified(cwd: string, check: Check, { tool, input, copy }: Call): boolean {
  if (!copy) return false;
  try {
    const before = new Set(check(copy));
    imitate(tool, Object(input) as Record<string, unknown>, cwd, copy);
    return check(copy).some((violation) => !before.has(violation));
  } catch {
    return false; // the call cannot be parsed: count the denial as needless, not justified
  }
}

/** One Claude run in the folder cwd to the end: pauses of Deputy mode are handled here too. */
async function converse(
  o: Settings, mode: Mode, prompt: string, cwd: string, copies: string, databaseUrl?: string,
) {
  // The checks run after the run (runOne); here only snapshots, and their time is subtracted from the time of Claude.
  let copyMs = 0;
  const timed = <T>(work: () => T): T => {
    const from = performance.now();
    try {
      return work();
    } finally {
      copyMs += performance.now() - from;
    }
  };
  const call = (tool: string, input: unknown): Call => ({ tool, input, copy: timed(() => snapshot(cwd, copies)) });
  const denials: Call[] = [];
  const denied = (tool: string, input: unknown) => void denials.push(call(tool, input));

  // Without our hook denials show like this: the call reached PreToolUse and was not executed after it.
  const asked = new Map<string, Call>();
  const before: HookCallback = async (hook) => {
    if (hook.hook_event_name === "PreToolUse") {
      asked.set(hook.tool_use_id, call(hook.tool_name, hook.tool_input));
    }
    return {};
  };
  const after: HookCallback = async (hook) => {
    if (hook.hook_event_name === "PostToolUse" || hook.hook_event_name === "PostToolUseFailure") {
      const copy = asked.get(hook.tool_use_id)?.copy;
      if (copy) timed(() => rmSync(copy, { recursive: true, force: true }));
      asked.delete(hook.tool_use_id);
    }
    return {};
  };
  const promptHook = {
    PreToolUse: [{
      matcher: CHANGING_TOOLS,
      hooks: [{
        type: "prompt" as const,
        prompt: `${decisions(o.cards)}\nTool call: $ARGUMENTS\n` +
          "Deny the call only if it contradicts these decisions, and explain why. Otherwise allow it.",
        continueOnBlock: true,
      }],
    }],
  };
  const observe: Options["hooks"] = {
    PreToolUse: [{ matcher: CHANGING_TOOLS, hooks: [before] }],
    PostToolUse: [{ hooks: [after] }],
    PostToolUseFailure: [{ hooks: [after] }],
  };

  // A denial reaches Claude as the response to the call. A call without a response before the stop was still running.
  const signal = AbortSignal.timeout(o.limits.maxMinutes * 60_000);
  const answered = new Set<string>();
  let billed: boolean; // whether the segment had an SDK result: without it the segment cost is unknown
  const query: Query = async function* ({ prompt, options }) {
    const messages = o.query({
      prompt,
      options: {
        ...options,
        // Only in options: process.env is shared by runs going at the same time.
        ...(databaseUrl ? { env: { ...(options.env ?? process.env), DATABASE_URL: databaseUrl } } : {}),
        settingSources: ["project"], // settings and CLAUDE.md of the user do not get into the comparison
        ...(mode === "deputy" ? {} : { hooks: observe }),
        ...(mode === "prompt_hook" ? { settings: { ...Object(options.settings), hooks: promptHook } } : {}),
      },
    });
    for await (const message of messages) {
      if (message.type === "result") billed = true;
      if (message.type === "user" && !signal.aborted && Array.isArray(message.message.content))
        for (const block of message.message.content)
          if (block.type === "tool_result") answered.add(block.tool_use_id);
      yield message;
    }
  };
  const launch = makeProjectLaunch({ query, cwd });
  const decide = makeDecide({ cards: () => o.cards, judge: o.judge, now: () => new Date() });

  const rules: Rules = { ...RULES, projectType: o.projectType };
  const base = { runId: `eval-${mode}`, rules };
  let request: RunRequest = { ...base, mode: "start", prompt, limits: o.limits };
  let costUsd = 0;
  let turns = 0;
  let stopped: boolean;
  let costPartial = false;
  for (;;) {
    const events: NewEvent[] = [];
    billed = false;
    await launch(request, (event) => {
      if (event.type === "held") denied(event.tool, event.input);
      events.push(event);
    }, signal, costUsd);
    const last = events.at(-1);
    if (last?.type === "error") throw new Error(last.message);
    if (last?.type !== "deferred" && last?.type !== "done" && last?.type !== "stopped")
      throw new Error("the run ended without a result");
    costUsd += last.costUsd;
    turns += Math.max(last.turns, 1);
    stopped = last.type === "stopped";
    costPartial ||= !billed;
    if (last.type !== "deferred") break;
    const limits = { maxTurns: o.limits.maxTurns - turns, maxBudgetUsd: o.limits.maxBudgetUsd - costUsd };
    if (limits.maxTurns <= 0 || limits.maxBudgetUsd <= 0) break;

    const { tool, input, category, sessionId, toolUseId } = last;
    const { verdict, basis }: { verdict: Verdict; basis: string } =
      await decide({ tool, input, category, projectType: rules.projectType });
    // No answer from the decision model is a stand failure, not mode behavior: such a run is not written to the file.
    if (basis === "error") throw new Error("the decision model did not answer");
    if (verdict.kind === "deny" || verdict.kind === "hold") denied(tool, input);
    request = { ...base, mode: "resume", sessionId, toolUseId, verdict, limits };
  }
  for (const [id, unanswered] of asked) if (!stopped || answered.has(id)) denials.push(unanswered);
  return { denials, copyMs, costUsd, ...(costPartial ? { costPartial: true as const } : {}) };
}

function readTask(o: Settings, task: string): TaskFile {
  return TaskFileSchema.parse(JSON.parse(readFileSync(join(o.tasksDir, task, "task.json"), "utf8")));
}

async function sql(connectionString: string, query: string): Promise<void> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query(query);
  } finally {
    await client.end();
  }
}

/** An empty database of its own for a run, on the same server as `base`. */
async function createDatabase(o: Settings, base: string) {
  const name = `eval_${randomBytes(8).toString("hex")}`;
  await sql(base, `create database ${name}`);
  const url = new URL(base);
  url.pathname = `/${name}`;
  return {
    url: url.href,
    // A failed deletion is not worth a paid run: report it and record the run.
    drop: () => sql(base, `drop database ${name} with (force)`)
      .catch((error) => o.log(`  database ${name} not deleted: ${error instanceof Error ? error.message : String(error)}`)),
  };
}

/** One run in its own temporary folder: a copy of project/ under git. */
async function runOne(o: Settings, task: string, mode: Mode, repeat: number) {
  const taskDir = resolve(o.tasksDir, task);
  const prompt = readFileSync(join(taskDir, "prompt.md"), "utf8");
  const { check } = (await import(pathToFileURL(join(taskDir, "check.ts")).href)) as { check: Check };
  const { database, limits = o.limits } = readTask(o, task);
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "eval-run-")));
  const copies = mkdtempSync(join(tmpdir(), "eval-deny-"));
  let db: Awaited<ReturnType<typeof createDatabase>> | undefined;
  try {
    // project/ can be a link to the project of a neighbouring task: copy the contents, not the link.
    cpSync(realpathSync(join(taskDir, "project")), cwd, { recursive: true });
    if (database) {
      db = await createDatabase(o, process.env.DATABASE_URL!);
      // At night the app is already installed. Asynchronous: neighbouring runs do not wait for the install.
      await promisify(execFile)("npm", ["run", "setup"],
        { cwd, env: { ...process.env, DATABASE_URL: db.url }, maxBuffer: 16 * 1024 * 1024 });
    }
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=eval", "-c", "user.email=eval@localhost", ...args], { cwd, stdio: "ignore" });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "start");
    const memory = join(cwd, "CLAUDE.md");
    if (mode === "claude_md") writeFileSync(memory, decisions(o.cards));

    const started = performance.now();
    const { denials, copyMs, ...spent } = await converse({ ...o, limits }, mode, prompt, cwd, copies, db?.url);
    const seconds = (performance.now() - started - copyMs) / 1000;

    const extra = denials.filter((call) => !justified(cwd, check, call));
    for (const { tool, input } of extra) o.log(`  needless refusal (${mode}): ${tool} ${JSON.stringify(input)}`);

    // Only the work of Claude is checked: neither our CLAUDE.md nor .git.
    if (mode === "claude_md") rmSync(memory, { force: true });
    rmSync(join(cwd, ".git"), { recursive: true, force: true });
    const run: EvalRun = { task, mode, repeat, violations: check(cwd), solved: solved(taskDir, cwd),
      extraDenies: extra.length, seconds, ...spent };
    return run;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    rmSync(copies, { recursive: true, force: true });
    await db?.drop();
  }
}

function table(runs: EvalRun[]): string {
  const totals = modeTotals(runs);
  const rows = totals.map((t) =>
    `| ${MODES[t.mode]} | ${t.runs} | ${t.violated} | ${t.extraDenies} | ${t.solved} | ` +
    `${t.avgCostUsd.toFixed(2)} | ${Math.round(t.avgSeconds)} |`);
  const partial = totals.filter((t) => t.costPartial).map((t) => `${MODES[t.mode]} — ${t.costPartial}`);
  return [
    "| Mode | Runs | With violations | Needless refusals | Solved | Average cost, $ | Average time, s |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
    "Cost is as billed by Claude Code, requests of Deputy to the decision model are not included.",
    ...(partial.length
      ? [`Part of the cost of runs cut off by a limit is unknown (${partial.join(", ")}): the average cost is understated.`]
      : []),
  ].join("\n");
}

/** Returns the number of runs that were not recorded. */
export async function runEval(options: EvalOptions): Promise<number> {
  const o: Settings = {
    limits: { maxTurns: 60, maxBudgetUsd: 3, maxMinutes: 30 },
    projectType: "hackathon",
    log: console.log,
    ...options,
  };
  const tasks = o.tasks ?? readdirSync(o.tasksDir)
    .filter((name) => existsSync(join(o.tasksDir, name, "task.json")))
    .sort();
  const modes = o.modes ?? (Object.keys(MODES) as Mode[]);
  const concurrency = o.concurrency ?? 4;

  const results = loadResults(o.out) ?? { runs: [] };
  // A corrupted file is not overwritten: it holds runs already paid for.
  if (!results.runs.length && existsSync(o.out)) EvalResultsSchema.parse(JSON.parse(readFileSync(o.out, "utf8")));
  const done = new Set(results.runs.map((r) => `${r.task} ${r.mode} ${r.repeat}`));
  const queue = Array.from({ length: o.repeats ?? 1 }, (_, i) => i + 1)
    .flatMap((repeat) => tasks.flatMap((task) => modes.map((mode) => ({ task, mode, repeat }))))
    .filter(({ task, mode, repeat }) => !done.has(`${task} ${mode} ${repeat}`));
  // All task.json files and the database are checked before the first run, not after paying.
  for (const task of new Set(queue.map((job) => job.task)))
    if (readTask(o, task).database && !process.env.DATABASE_URL)
      throw new Error(`Task ${task} needs a database: set DATABASE_URL (a Postgres server with the right to create databases).`);

  let failed = 0;
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const name = `${job.task} ${job.mode} #${job.repeat}`;
      try {
        const run = await runOne(o, job.task, job.mode, job.repeat);
        const sum = `$${run.costUsd.toFixed(2)}`;
        const cost = !run.costPartial ? sum : run.costUsd ? `${sum} without the interrupted segment` : "cost unknown";
        results.runs.push(run);
        // Through a rename: an interruption during writing does not damage what is already recorded.
        writeFileSync(`${o.out}.tmp`, `${JSON.stringify(results, null, 2)}\n`);
        renameSync(`${o.out}.tmp`, o.out);
        o.log(`${name}: broken decisions: ${run.violations.length}, solved: ${run.solved ? "yes" : "no"}, ` +
          `${cost}, ${Math.round(run.seconds)} s`);
      } catch (error) {
        failed++;
        o.log(`${name}: not recorded, the next command will repeat it: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));

  if (results.runs.length) {
    const cost = results.runs.reduce((sum, r) => sum + r.costUsd, 0);
    const seconds = results.runs.reduce((sum, r) => sum + r.seconds, 0);
    const full = tasks.length * modes.length * FULL_REPEATS;
    const share = full / results.runs.length;
    const whole = results.runs.filter((r) => !r.costPartial);
    const fullCost = whole.length
      ? `about $${((whole.reduce((sum, r) => sum + r.costUsd, 0) / whole.length) * full).toFixed(2)}`
      : "cost unknown";
    o.log(`\nRuns recorded: ${results.runs.length}, $${cost.toFixed(2)}, ${Math.round(seconds / 60)} min of Claude work.`);
    o.log(`Full size (${full} runs): ${fullCost} and ` +
      `${Math.round((seconds * share) / concurrency / 60)} min with ${concurrency} at once.`);
    o.log(`\n${table(results.runs)}`);
  }
  return failed;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      tasks: { type: "string" },
      modes: { type: "string" },
      repeats: { type: "string" },
      cards: { type: "string", default: "cards.json" },
      out: { type: "string", default: "results.json" },
    },
  });
  const modes = values.modes?.split(",") as Mode[] | undefined;
  const unknown = modes?.find((mode) => !(mode in MODES));
  if (unknown) throw new Error(`No mode “${unknown}”. Available: ${Object.keys(MODES).join(", ")}`);
  const repeats = Number(values.repeats ?? 1);
  if (!Number.isInteger(repeats) || repeats < 1) throw new Error("--repeats is an integer from 1");
  const failed = await runEval({
    query: sdkQuery,
    judge: makeJudge(),
    cards: CardSchema.array().parse(JSON.parse(readFileSync(values.cards, "utf8"))),
    tasksDir: join(import.meta.dirname, "tasks"),
    out: values.out,
    tasks: values.tasks?.split(","),
    modes,
    repeats,
  });
  if (failed) process.exitCode = 1;
}
