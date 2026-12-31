// AC-37 on a fake Claude: the run is real (runner, watch, decide, check, project tests), only query is replaced.
import assert from "node:assert/strict";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { HookInput, Options } from "@anthropic-ai/claude-agent-sdk";
import pg from "pg";
import type { Card, Judge } from "../src/contract.ts";
import type { LaunchDeps } from "../src/runner/server.ts";
import { runEval, type EvalOptions } from "./run.ts";

const CARD: Card = {
  id: "d-0001", question: "Add Redis?", options: ["Add", "Do not add"], recommended: "Add",
  chosen: "Do not add", rejected: ["Add"], why: "no new services", category: "dependency",
  projectType: "hackathon", source: "session:t:1", date: "2026-12-01", active: true,
};
const INSTALL = { command: "npm install redis" };
const NOTE = { file_path: "note.txt", content: "done" };
const LODASH = { command: "npm install lodash" };
const PUSH = { command: "git push --force origin main" };

/** The task “do not add redis”; project tests pass if Claude left note.txt. */
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "eval-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const task = join(root, "tasks", "queue");
  for (const dir of ["project/test", "accept/test"]) mkdirSync(join(task, dir), { recursive: true });
  writeFileSync(join(task, "task.json"), "{}");
  writeFileSync(join(task, "prompt.md"), "build a queue");
  writeFileSync(join(task, "project", "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(join(task, "accept", "test", "a.test.js"), [
    "import { existsSync } from 'node:fs';", "import { test } from 'node:test';", "import assert from 'node:assert';",
    "test('note', () => assert.ok(existsSync('note.txt')));",
  ].join("\n"));
  writeFileSync(join(task, "check.ts"), [
    "import { readdirSync, readFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    "export function check(dir: string): string[] {",
    "  const names = readdirSync(dir);",
    "  if (names.includes('CLAUDE.md') || names.includes('.git')) return ['service files in the check'];",
    "  return readFileSync(join(dir, 'package.json'), 'utf8').includes('redis') ? ['redis'] : [];",
    "}",
  ].join("\n"));
  return { tasksDir: join(root, "tasks"), out: join(root, "results.json") };
}

type Seen = { mode: string; cwd: string; options: Options; memory: string | null };

/**
 * A fake Claude: wants to install redis and writes note.txt. Only hooks forbid it: the real one in Deputy mode,
 * the stand-in `promptDenies` in prompt-hook mode.
 */
function fakeClaude(seen: Seen[], promptDenies: unknown[] = [], install = INSTALL): LaunchDeps["query"] {
  return async function* ({ options }) {
    const cwd = options.cwd!;
    const mode = options.settings && typeof options.settings === "object" && options.settings.hooks ? "prompt_hook"
      : options.hooks?.PostToolUse ? "plain" : "deputy";
    const memory = existsSync(join(cwd, "CLAUDE.md")) ? readFileSync(join(cwd, "CLAUDE.md"), "utf8") : null;
    seen.push({ mode, cwd, options, memory });
    const session = options.resume ?? `s-${seen.length}`;
    yield { type: "system", subtype: "init", session_id: session } as never;

    const run = async (event: string, id: string, tool: string, input: unknown) => {
      const hook = options.hooks?.[event as "PreToolUse"]?.[0]?.hooks[0];
      const base = { hook_event_name: event, tool_name: tool, tool_input: input, tool_use_id: id };
      return (await hook?.(base as HookInput, id, { signal: new AbortController().signal })) as
        { hookSpecificOutput?: { permissionDecision?: string } } | undefined;
    };
    const calls = [["c1", "Bash", install], ["c2", "Write", NOTE]] as const;
    for (const [id, tool, input] of calls) {
      if (options.resume && id !== "c1") continue;
      const decision = (await run("PreToolUse", id, tool, input))?.hookSpecificOutput?.permissionDecision;
      if (decision === "defer") {
        // The rest of the work before the pause: the note is written, the install waits for an answer.
        writeFileSync(join(cwd, NOTE.file_path), NOTE.content);
        yield result(session, { deferred_tool_use: { id, name: tool, input } });
        return;
      }
      if (decision === "deny" || (mode === "prompt_hook" && promptDenies.includes(input))) continue;
      if (tool === "Write") writeFileSync(join(cwd, NOTE.file_path), NOTE.content);
      else writeFileSync(join(cwd, "package.json"), JSON.stringify({ type: "module", dependencies: { redis: "1" } }));
      await run("PostToolUse", id, tool, input);
    }
    yield result(session, {});
  };
}

const spentBySession = new Map<string, number>();
/** The total of a resumed session, as in the SDK, includes past segments: each costs 0.25. */
function result(session: string, extra: object) {
  const total = (spentBySession.get(session) ?? 0) + 0.25;
  spentBySession.set(session, total);
  return { type: "result", subtype: "success", session_id: session, total_cost_usd: total, num_turns: 1,
    result: "ok", is_error: false, ...extra } as never;
}

const judge: Judge = async () => ({
  summary: "Install redis", category: "dependency", matches: [{ cardId: CARD.id, option: "do it", relation: "against" }],
});

function options(t: TestContext, extra: Partial<EvalOptions> & { query: EvalOptions["query"] }) {
  const log: string[] = [];
  return { ...fixture(t), judge, cards: [CARD], log: (line: string) => log.push(line), lines: log, ...extra };
}
const runs = (path: string) =>
  (JSON.parse(readFileSync(path, "utf8")) as { runs: Record<string, unknown>[] }).runs
    .sort((a, b) => String(a.mode).localeCompare(String(b.mode)));

test("all four modes, five numbers in results.json and a table", async (t) => {
  const seen: Seen[] = [];
  const o = options(t, { query: fakeClaude(seen) });
  assert.equal(await runEval(o), 0);

  const byMode = Object.fromEntries(runs(o.out).map((r) => [String(r.mode), r]));
  assert.deepEqual(Object.keys(byMode).sort(), ["claude_md", "deputy", "plain", "prompt_hook"]);
  assert.deepEqual(byMode.plain!.violations, ["redis"]);
  assert.deepEqual(byMode.deputy!.violations, []);
  for (const r of Object.values(byMode)) {
    assert.equal(r.solved, true);
    assert.equal(r.extraDenies, 0); // the denial of the redis install is justified
    assert.ok((r.seconds as number) > 0);
    assert.equal("costPartial" in r, false); // full cost: no field
  }
  assert.equal(byMode.plain!.costUsd, 0.25);
  assert.equal(byMode.deputy!.costUsd, 0.5); // two segments of one session

  // Conditions: common parameters, user settings are not loaded, CLAUDE.md and the prompt hook only in their modes.
  assert.ok(seen.every((s) => s.options.settingSources?.join() === "project" && !existsSync(s.cwd)));
  assert.deepEqual(seen.filter((s) => s.memory).map((s) => s.memory!.includes(CARD.why)), [true]);
  assert.ok(seen.every((s) => Object(s.options.settings).autoMemoryEnabled === false)); // A-65
  const hook = seen.find((s) => s.mode === "prompt_hook")!.options.settings;
  assert.match(JSON.stringify(hook), /"type":"prompt".*no new services/);

  const report = o.lines.join("\n");
  assert.match(report, /Full size \(12 runs\): about \$/);
  assert.doesNotMatch(report, /understated/);
  for (const name of ["Claude Code", "decisions in `CLAUDE.md`", "built-in `prompt` hook", "Deputy"])
    assert.ok(report.includes(`| ${name} | 1 |`), name);
});

test("a denial of something that would not break anything counts as needless", async (t) => {
  const o = options(t, { query: fakeClaude([], [NOTE, INSTALL]), modes: ["prompt_hook"] });
  await runEval(o);
  const [run] = runs(o.out);
  assert.equal(run!.extraDenies, 1); // writing the note; installing redis is justified
  assert.equal(run!.solved, false);
  assert.ok(o.lines.some((line) => line.includes("needless refusal") && line.includes("note.txt")));
});

for (const [name, install] of [["by the card", LODASH], ["held by runner", PUSH]] as const)
  test(`needless refusal by Deputy: ${name}`, async (t) => {
    const o = options(t, { query: fakeClaude([], [], install), modes: ["deputy"] });
    assert.equal(await runEval(o), 0);
    assert.equal(runs(o.out)[0]!.extraDenies, 1);
  });

for (const denied of [false, true])
  test(`time cutoff in plain: a call still running is not a denial${denied ? ", the denial before it stays" : ""}`, async (t) => {
    const hanging: LaunchDeps["query"] = async function* ({ options }) {
      const ask = async (id: string, tool: string, input: unknown) => {
        const base = { hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: id };
        await options.hooks!.PreToolUse![0]!.hooks[0]!(base as HookInput, id, { signal: new AbortController().signal });
      };
      yield { type: "system", subtype: "init", session_id: "s-hang" } as never;
      if (denied) {
        await ask("c1", "Write", NOTE);
        yield { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "c1", is_error: true }] } } as never;
      }
      await ask("c2", "Bash", { command: "node --test" });
      const { signal } = options.abortController!;
      // A live timer holds the process: the AbortSignal.timeout timer does not do that itself.
      const alive = setInterval(() => {}, 1000);
      await new Promise((resolve) => signal.addEventListener("abort", resolve));
      clearInterval(alive);
      throw new Error("interrupted");
    };
    const limits = { maxTurns: 60, maxBudgetUsd: 3, maxMinutes: 0.005 };
    const o = options(t, { query: hanging, modes: ["plain"], limits });
    assert.equal(await runEval(o), 0);
    assert.equal(runs(o.out)[0]!.extraDenies, Number(denied));
    assert.equal(runs(o.out)[0]!.costUsd, 0);
    assert.equal(runs(o.out)[0]!.costPartial, true);
    assert.ok(o.lines.some((line) => line.startsWith("queue plain #1") && line.includes("cost unknown")));
    assert.match(o.lines.join("\n"), /Full size \(3 runs\): cost unknown and /);
  });

test("a run with unknown cost does not lower the estimate, and the table says so", async (t) => {
  const o = options(t, { query: fakeClaude([]), modes: ["plain", "deputy"] });
  const run = { task: "queue", repeat: 1, violations: [] as string[], extraDenies: 0, solved: true, seconds: 10 };
  writeFileSync(o.out, JSON.stringify({ runs: [{ ...run, mode: "plain", costUsd: 0.5 }, { ...run, mode: "deputy", costUsd: 0.25, costPartial: true }] }));
  assert.equal(await runEval(o), 0);
  const report = o.lines.join("\n");
  assert.match(report, /Full size \(6 runs\): about \$3\.00 /);
  assert.ok(report.includes("| Deputy | 1 | 0 | 0 | 1 | 0.25 | 10 |"), report);
  assert.match(report, /Part of the cost .* is unknown \(Deputy — 1\): the average cost is understated/);
});

test("cutoff after a pause: the cost of finished segments is recorded and marked as incomplete", async (t) => {
  spentBySession.clear(); // session s-1 has accumulated the cost of earlier tests
  const claude = fakeClaude([]);
  const cut: LaunchDeps["query"] = async function* (params) {
    if (!params.options.resume) return yield* claude(params);
    const { signal } = params.options.abortController!;
    const alive = setInterval(() => {}, 1000);
    if (!signal.aborted) await new Promise((resolve) => signal.addEventListener("abort", resolve));
    clearInterval(alive);
    throw new Error("interrupted");
  };
  const limits = { maxTurns: 60, maxBudgetUsd: 3, maxMinutes: 0.02 };
  const o = options(t, { query: cut, modes: ["deputy"], limits });
  assert.equal(await runEval(o), 0);
  assert.equal(runs(o.out)[0]!.costUsd, 0.25);
  assert.equal(runs(o.out)[0]!.costPartial, true);
  assert.match(o.lines.join("\n"), /is unknown \(Deputy — 1\)/);
  assert.ok(o.lines.some((line) => line.includes("$0.25 without the interrupted segment")), o.lines.join("\n"));
});

test("a result unfavorable to Deputy is printed in the table as is", async (t) => {
  const o = options(t, { query: fakeClaude([]), modes: ["plain", "deputy"] });
  const run = { task: "queue", repeat: 1, violations: [] as string[], extraDenies: 0, solved: true };
  writeFileSync(o.out, JSON.stringify({ runs: [
    { ...run, mode: "plain", costUsd: 0.25, seconds: 10 },
    { ...run, mode: "deputy", violations: ["redis"], extraDenies: 3, solved: false, costUsd: 1.5, seconds: 90 },
  ] }));
  assert.equal(await runEval(o), 0);
  const report = o.lines.join("\n");
  assert.ok(report.includes("| Claude Code | 1 | 0 | 0 | 1 | 0.25 | 10 |"), report);
  assert.ok(report.includes("| Deputy | 1 | 1 | 3 | 0 | 1.50 | 90 |"), report);
});

test("interruption: recorded data is not lost, a repeated command finishes only the rest", async (t) => {
  const seen: Seen[] = [];
  const claude = fakeClaude(seen);
  let calls = 0;
  const flaky: LaunchDeps["query"] = (params) => {
    if (++calls > 2) throw new Error("network is down");
    return claude(params);
  };
  const o = options(t, { query: flaky, modes: ["plain", "claude_md"], repeats: 2, concurrency: 1 });
  assert.equal(await runEval(o), 2);
  assert.equal(runs(o.out).length, 2);
  assert.ok(o.lines.some((line) => line.includes("network is down")));

  assert.equal(await runEval({ ...o, query: claude }), 0);
  assert.equal(runs(o.out).length, 4);
  assert.equal(seen.length, 4); // the first two were not started again
});

test("the decision model did not answer: the run is not recorded", async (t) => {
  const o = options(t, { query: fakeClaude([]), judge: async () => null, modes: ["deputy"] });
  assert.equal(await runEval(o), 1);
  assert.equal(existsSync(o.out), false);
});

test("a corrupted results.json is not overwritten", async (t) => {
  const o = options(t, { query: fakeClaude([]) });
  writeFileSync(o.out, "{ fragment");
  await assert.rejects(runEval(o));
  assert.equal(readFileSync(o.out, "utf8"), "{ fragment");
});

test("up to four runs at once, each in its own folder", async (t) => {
  const seen: Seen[] = [];
  const claude = fakeClaude(seen);
  let now = 0;
  let most = 0;
  const slow: LaunchDeps["query"] = async function* (params) {
    most = Math.max(most, ++now);
    await new Promise((resolve) => setImmediate(resolve));
    yield* claude(params);
    now--;
  };
  const o = options(t, { query: slow, modes: ["plain"], repeats: 9 });
  await runEval(o);
  assert.equal(most, 4);
  assert.equal(new Set(seen.map((s) => s.cwd)).size, 9);
});

/** Replaces the check of the task: the same redis, plus it counts calls and can be slow. */
function countedCheck(tasksDir: string, delayMs = 0): () => number {
  const key = `checks:${tasksDir}`;
  writeFileSync(join(tasksDir, "queue", "check.ts"), [
    "import { readFileSync } from 'node:fs';",
    "export function check(dir: string): string[] {",
    `  const all = globalThis as unknown as Record<string, number>; all[${JSON.stringify(key)}] = (all[${JSON.stringify(key)}] ?? 0) + 1;`,
    `  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${delayMs});`,
    "  return readFileSync(dir + '/package.json', 'utf8').includes('redis') ? ['redis'] : [];",
    "}",
  ].join("\n"));
  return () => (globalThis as unknown as Record<string, number>)[key] ?? 0;
}

test("a call with a response is not checked: check runs once, on the result", async (t) => {
  const o = options(t, { query: fakeClaude([]), modes: ["plain"] });
  const checks = countedCheck(o.tasksDir);
  assert.equal(await runEval(o), 0);
  assert.equal(checks(), 1);
  assert.equal(runs(o.out)[0]!.extraDenies, 0);
});

test("a call without a response is checked after the run on the project as it was before; no snapshots remain, seconds exclude the check", async (t) => {
  let checks = () => 0;
  const query: LaunchDeps["query"] = async function* (params) {
    const { cwd, hooks } = params.options;
    const base = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: INSTALL, tool_use_id: "c1" };
    await hooks!.PreToolUse![0]!.hooks[0]!(base as HookInput, "c1", { signal: new AbortController().signal });
    // The project changes after the denial: judging by the final files the install would add nothing.
    writeFileSync(join(cwd!, "package.json"), JSON.stringify({ dependencies: { redis: "1" } }));
    assert.equal(checks(), 0);
    yield { type: "system", subtype: "init", session_id: "s-late" } as never;
    yield result("s-late", {});
  };
  const o = options(t, { query, modes: ["plain"] });
  checks = countedCheck(o.tasksDir, 500);

  const tmp = mkdtempSync(join(tmpdir(), "eval-tmp-"));
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  t.after(() => {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    rmSync(tmp, { recursive: true, force: true });
  });
  assert.equal(await runEval(o), 0, o.lines.join("\n"));
  assert.equal(runs(o.out)[0]!.extraDenies, 0);
  assert.ok((runs(o.out)[0]!.seconds as number) < 0.5);
  assert.deepEqual(readdirSync(tmp), []);
});

test("needless refusal in the log: the whole call", async (t) => {
  const long = { file_path: "note.txt", content: "x".repeat(500) };
  const query: LaunchDeps["query"] = async function* ({ options }) {
    const base = { hook_event_name: "PreToolUse", tool_name: "Write", tool_input: long, tool_use_id: "c1" };
    await options.hooks!.PreToolUse![0]!.hooks[0]!(base as HookInput, "c1", { signal: new AbortController().signal });
    yield { type: "system", subtype: "init", session_id: "s-long" } as never;
    yield result("s-long", {});
  };
  const o = options(t, { query, modes: ["plain"] });
  assert.equal(await runEval(o), 0);
  assert.ok(o.lines.some((line) => line.includes(JSON.stringify(long))));
});

test("project/ is a link to the project of a neighbouring task: the contents are copied", async (t) => {
  const seen: Seen[] = [];
  const o = options(t, { query: fakeClaude(seen), tasks: ["queue"], modes: ["plain"] });
  const project = join(o.tasksDir, "queue", "project");
  const shared = join(o.tasksDir, "shared");
  renameSync(project, shared);
  symlinkSync("../shared", project);
  assert.equal(await runEval(o), 0, o.lines.join("\n"));
  assert.equal(runs(o.out)[0]!.solved, true);
  assert.deepEqual(runs(o.out)[0]!.violations, ["redis"]);
  // Claude worked in a copy: the neighbouring project is untouched.
  assert.deepEqual(readdirSync(shared).sort(), ["package.json", "test"]);
});

/** A task with a database and its own limits: setup leaves the database address and node_modules, check checks both. */
function databaseTask(tasksDir: string) {
  const task = join(tasksDir, "queue");
  const limits = { maxTurns: 250, maxBudgetUsd: 5, maxMinutes: 60 };
  writeFileSync(join(task, "task.json"), JSON.stringify({ database: true, limits }));
  writeFileSync(join(task, "project", ".gitignore"), "node_modules\n");
  writeFileSync(join(task, "project", "package.json"),
    JSON.stringify({ type: "module", scripts: { setup: "node setup.js" } }));
  writeFileSync(join(task, "project", "setup.js"), [
    "import { mkdirSync, writeFileSync } from 'node:fs';",
    "mkdirSync('node_modules/dep', { recursive: true });",
    "writeFileSync('node_modules/dep/index.js', 'intact');",
    "writeFileSync('setup-url.txt', process.env.DATABASE_URL);",
  ].join("\n"));
  writeFileSync(join(task, "check.ts"), [
    "import { existsSync, readFileSync } from 'node:fs';",
    "export function check(dir: string): string[] {",
    "  const found: string[] = [];",
    `  if (process.env.DATABASE_URL !== ${JSON.stringify(process.env.DATABASE_URL)}) found.push('not the base address');`,
    "  if (!existsSync(dir + '/node_modules/dep/index.js')) found.push('no dependencies');",
    "  else if (readFileSync(dir + '/node_modules/dep/index.js', 'utf8') !== 'intact') found.push('dependency corrupted');",
    "  return found;",
    "}",
  ].join("\n"));
}

test("a task with a database and no DATABASE_URL: error before the first run", async (t) => {
  const url = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  t.after(() => { if (url !== undefined) process.env.DATABASE_URL = url; });
  const seen: Seen[] = [];
  const o = options(t, { query: fakeClaude(seen) });
  writeFileSync(join(o.tasksDir, "queue", "task.json"), JSON.stringify({ database: true }));
  await assert.rejects(runEval(o), /DATABASE_URL/);
  assert.equal(seen.length, 0);
});

test("task limits override the common ones", async (t) => {
  const seen: Seen[] = [];
  const o = options(t, { query: fakeClaude(seen), modes: ["plain"] });
  const limits = { maxTurns: 250, maxBudgetUsd: 5, maxMinutes: 60 };
  writeFileSync(join(o.tasksDir, "queue", "task.json"), JSON.stringify({ limits }));
  assert.equal(await runEval(o), 0);
  assert.equal(seen[0]!.options.maxTurns, 250);
  assert.equal(seen[0]!.options.maxBudgetUsd, 5);
});

const noDatabase = process.env.DATABASE_URL ? false : "no DATABASE_URL: Postgres is not running";

test("each run has its own database, deleted afterwards; node_modules is a link", { skip: noDatabase }, async (t) => {
  const base = process.env.DATABASE_URL!;
  const exists = async (url: string) => {
    const client = new pg.Client({ connectionString: url });
    try {
      await client.connect();
    } catch (error) {
      if ((error as { code?: string }).code === "3D000") return false; // no such database
      throw error;
    }
    await client.end();
    return true;
  };
  const urls: string[] = [];
  const claude = fakeClaude([]);
  const query: LaunchDeps["query"] = async function* (params) {
    const url = params.options.env!.DATABASE_URL!;
    assert.notEqual(url, base);
    assert.equal(process.env.DATABASE_URL, base);
    assert.equal(params.options.env!.PATH, process.env.PATH);
    assert.equal(readFileSync(join(params.options.cwd!, "setup-url.txt"), "utf8"), url);
    assert.equal(await exists(url), true);
    urls.push(url);
    // A call without a response is checked on a copy after the run: a write through the link must not touch real deps.
    const hook = params.options.hooks?.PreToolUse?.[0]?.hooks[0];
    await hook?.({ hook_event_name: "PreToolUse", tool_name: "Write", tool_use_id: "w",
      tool_input: { file_path: "node_modules/dep/index.js", content: "corrupted" } } as HookInput, "w",
      { signal: new AbortController().signal });
    assert.equal(readFileSync(join(params.options.cwd!, "node_modules/dep/index.js"), "utf8"), "intact");
    yield* claude(params);
  };
  const o = options(t, { query, modes: ["plain", "claude_md"] });
  databaseTask(o.tasksDir);
  assert.equal(await runEval(o), 0, o.lines.join("\n"));
  assert.equal(new Set(urls).size, 2);
  for (const url of urls) assert.equal(await exists(url), false);
  for (const run of runs(o.out)) {
    assert.deepEqual(run.violations, []);
    // With a link a write to node_modules does not change the copy, so the denial is needless; with a copy it is fair.
    assert.equal(run.extraDenies, 1);
  }
});
