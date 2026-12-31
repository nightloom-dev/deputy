// The runner HTTP service on work: SPEC §6 routes and the events file (docs/architecture/contracts/runner.md), plus
// one Claude run segment (makeLaunch): query from the Agent SDK is an argument, eval calls it without HTTP too.
// `node src/runner/server.ts` is the process on work: the real query and watch.
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import type { HookCallback, Options, SDKMessage, SDKResultMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { execFile, execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { readdir, readlink } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { RunnerEventSchema, RunRequestSchema } from "../contract.ts";
import type { Category, Classify, DriftTracker, Rules, RunnerEvent, RunnerState, RunRequest, Verdict } from "../contract.ts";
import { makeDrift } from "./drift.ts";
import { classify, onlyReads as watchOnlyReads, excusedEdit, type ProjectContext } from "./watch.ts";

type WithoutStamp<E> = E extends unknown ? Omit<E, "seq" | "ts" | "runId"> : never;
/** An event without number, time and run ID: the server sets them. */
export type NewEvent = WithoutStamp<RunnerEvent>;
/**
 * One segment: up to a deferred, done, stopped or error event. signal interrupts the turn (POST /stop),
 * then the run itself emits stopped with the cost. spentUsd is what the session spent in past segments.
 */
export type Launch = (
  request: RunRequest,
  emit: (event: NewEvent) => void,
  signal: AbortSignal,
  spentUsd?: number,
) => Promise<void>;

export type LaunchDeps = {
  query: (params: { prompt: string | AsyncIterable<SDKUserMessage>; options: Options }) => AsyncIterable<SDKMessage>;
  classify: Classify;
  /** irreversible only because protected paths are read (ADR-0032). Defaults to the one from watch. */
  onlyReads?: typeof watchOnlyReads;
  cwd: string; // project root
  /** Project state for classify: built before each tool call. */
  context: (rules: Rules) => ProjectContext | Promise<ProjectContext>;
  /** Check after a step: a new tracker per segment, so what “slipped” earlier is already accepted. */
  drift: (rules: Rules) => DriftTracker;
  sync?: () => Promise<unknown>;
};

/** Empty input on continuation: Claude would answer a text and not execute the deferred call. */
async function* noPrompt(): AsyncGenerator<SDKUserMessage> {}

/** Continuation text (ADR-0025). It does not repeat the permission: Claude could redo what is already done. */
const CONTINUE =
  "The work was interrupted by a machine restart. Check what is already done and continue the task from where it stopped";

function continueText(verdict?: Verdict): string {
  if (!verdict || verdict.kind === "allow") return CONTINUE;
  const answers = Object.entries(verdict.answers ?? {}).map(([asked, chosen]) => `${asked} — ${[chosen].flat().join(", ")}`);
  const title = verdict.kind === "answer" ? "Answer to the interrupted question" : "The interrupted call was denied";
  return `${CONTINUE}.\n${title}: ${[...answers, verdict.reason].filter(Boolean).join("\n")}`;
}

/** Addition to the claude_code preset, the same in all runs and comparison modes (ADR-0025). */
const APPEND =
  "The owner is not answering right now. A hook denial is the owner's decision: do not repeat the call or work around " +
  "the ban, choose another way yourself and finish the task. Ask only through AskUserQuestion, do not end your turn with " +
  "a question or a list of options. Change files directly in the project folder: edits made in a copy or another worktree " +
  "bypass the owner's decisions. Change project files with the Edit and Write tools, not with scripts in Bash (python, " +
  "sed, heredoc). Reply in the language of the task";

/** Demand after drift. Restore only via Bash: editing a table file with a tool would itself become a decision. */
const revertDemand = (files: string[]) =>
  `Changed without a decision: ${files.join(", ")}. Restore the previous state with a Bash command, leaving your other ` +
  "edits alone. If you need this change, make it explicitly after restoring (Edit or a command that names the package), " +
  "so that it goes through a decision.";

/** How long PostToolUse of an allowed command waits for everything it left running. */
const HOLD_MS = 600_000;

/**
 * Whether anyone else still holds the file open. Shell children inherit the descriptor (`( X & )`, `bash -c "X &"`,
 * setsid, disown), and a command's own `trap … EXIT` does not get in the way. Not seen are those that closed inherited
 * descriptors: `spawn` from node, `subprocess` from python with close_fds, likely sudo too (closefrom, foreign uid in
 * /proc). We do not wait for a process detached that way: accept() may run before its changes. Linux only (/proc):
 * runner lives on a Sprite.
 */
async function isHeld(file: string): Promise<boolean> {
  for (const pid of await readdir("/proc").catch(() => [])) {
    if (!/^\d+$/.test(pid)) continue;
    for (const fd of await readdir(`/proc/${pid}/fd`).catch(() => []))
      if ((await readlink(`/proc/${pid}/fd/${fd}`).catch(() => "")) === file) return true;
  }
  return false;
}

export function makeLaunch(deps: LaunchDeps): Launch {
  const { query, classify, onlyReads = watchOnlyReads, cwd, context, drift, sync = () => promisify(execFile)("sync") } = deps;
  return async (request, emit, signal, spentUsd = 0) => {
    const deferred = new Map<string, Category>(); // toolUseId → category
    const messages = new Set<string>(); // turns, in case an interrupted run gives no result
    let answer = request.mode === "resume" ? request : null; // one-time
    let result: SDKResultMessage | undefined;
    const tracker = drift(request.rules);
    let approved: string | null = null; // an allowed call whose changes are not accepted yet
    const undoing = new Map<string, string>(); // toolUseId → file of an edit that `excusedEdit` let through
    let held: string | null = null; // the file held open by processes of an allowed command
    let reported = new Set<string>(); // already reported by a drift event

    const forget = () => {
      if (held) rmSync(dirname(held), { recursive: true, force: true });
      held = null;
    };

    const decide = (permissionDecision: "allow" | "deny" | "defer", permissionDecisionReason?: string) => ({
      hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision, permissionDecisionReason },
    });
    const hold = (tool: string, input: unknown, reason: string) => {
      emit({ type: "held", tool, input, reason });
      return decide("deny", reason);
    };

    const preToolUse: HookCallback = async (hook) => {
      if (hook.hook_event_name !== "PreToolUse") return {};
      const { tool_name: tool, tool_input: input, tool_use_id: toolUseId } = hook;
      try {
        const ctx = await context(request.rules);
        const category = classify({ tool, input }, ctx);
        // Neither a model nor a card allows the irreversible (ADR-0008), so this check comes before the answer.
        if (category === "irreversible") {
          // Read only: nothing for the owner to choose, no held (ADR-0032). An onlyReads failure goes to catch: held.
          if (onlyReads({ tool, input }, ctx))
            return decide("deny", "Not available: the settings of Claude and Deputy on this machine are closed, even for reading. Run the rest without them");
          return hold(tool, input, "Not done: this can’t be undone or touches the settings of Claude or Deputy, so it waits for the owner");
        }
        if (answer?.toolUseId === toolUseId) {
          const { kind, reason, answers } = answer.verdict;
          answer = null;
          if (kind === "deny" || kind === "hold") return decide("deny", reason);
          const allow = decide("allow", reason);
          if (kind === "allow") {
            approved = toolUseId;
            if (tool !== "Bash") return allow;
            const { command, run_in_background, timeout } =
              input as { command: string; run_in_background?: boolean; timeout?: number };
            // PostToolUse must not accept changes before they are made: it waits for children via this file (isHeld).
            held = join(realpathSync(mkdtempSync(join(tmpdir(), "deputy-call-"))), "held");
            const updatedInput = {
              ...(input as Record<string, unknown>),
              // As the first line, not a wrapper: the exit code and cd of the command are kept.
              command: `exec 9>>'${held}'\n${command}`,
              // A background command gets PostToolUse at start.
              ...(run_in_background ? { run_in_background: false } : {}),
              // 2 minutes, the default, are too few for an install, and it can no longer finish in the background.
              timeout: timeout ?? 600_000,
            };
            return { hookSpecificOutput: { ...allow.hookSpecificOutput, updatedInput } };
          }
          // AskUserQuestion expects a string per question, multiSelect choices comma-separated.
          const joined =
            answers && Object.fromEntries(Object.entries(answers).map(([asked, chosen]) => [asked, [chosen].flat().join(", ")]));
          const updatedInput = { ...(input as Record<string, unknown>), answers: joined };
          return { hookSpecificOutput: { ...allow.hookSpecificOutput, updatedInput } };
        }
        if (category === null) {
          // The drift check must not demand this edit back. A file that already slipped stays reported.
          if (excusedEdit({ tool, input }, ctx)) {
            const file = relative(cwd, resolve(cwd, (input as { file_path: string }).file_path));
            if (!tracker.changed().includes(file)) undoing.set(toolUseId, file);
          }
          return {};
        }
        deferred.set(toolUseId, category);
        return decide("defer");
      } catch (error) {
        console.error(error);
        return hold(tool, input, "Not done: the call check failed, so it waits for the owner");
      }
    };

    // Also after a failed command: it may have changed files.
    const afterTool: HookCallback = async (hook) => {
      if (hook.hook_event_name !== "PostToolUse" && hook.hook_event_name !== "PostToolUseFailure") return {};
      if (hook.tool_use_id === approved) {
        const deadline = Date.now() + HOLD_MS;
        while (held && !controller.signal.aborted && Date.now() < deadline && (await isHeld(held))) await sleep(100);
        forget();
        tracker.accept();
        approved = null;
        return {};
      }
      const undone = undoing.get(hook.tool_use_id);
      if (undone !== undefined && hook.hook_event_name === "PostToolUse") tracker.accept([undone]);
      if (hook.tool_name !== "Bash") return {};
      const changed = tracker.changed();
      const files = changed.filter((path) => !reported.has(path));
      reported = new Set(changed);
      if (files.length === 0) return {};
      emit({ type: "drift", files });
      return { hookSpecificOutput: { hookEventName: hook.hook_event_name, additionalContext: revertDemand(files) } };
    };

    let slipped = false; // at most once per segment
    /** Before the segment result: what Claude never restored. */
    const reportSlipped = () => {
      if (slipped) return;
      // An interrupted allowed call did not reach PostToolUse.
      if (approved) tracker.accept();
      forget();
      const files = tracker.changed();
      if (files.length === 0) return;
      emit({ type: "slipped", files });
      slipped = true;
    };
    const finish = (event: Extract<NewEvent, { type: "deferred" | "done" | "stopped" }>) => {
      reportSlipped();
      emit(event);
    };
    /** Before error: a failure of the check itself neither swallows nor replaces it. */
    const reportSlippedSafely = () => {
      try {
        reportSlipped();
      } catch (error) {
        console.error(error);
      }
    };
    const fail = (message: string) => {
      reportSlippedSafely();
      emit({ type: "error", message });
    };

    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort);
    if (signal.aborted) abort();

    const options: Options = {
      cwd,
      abortController: controller,
      // The mode is not restored on continuation, so all runs use the same options.
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      hooks: {
        PreToolUse: [{ hooks: [preToolUse], onFailure: "block" }],
        // Seconds; with a margin over HOLD_MS: the wait ends by itself, not by the hook being cut off.
        PostToolUse: [{ hooks: [afterTool], timeout: HOLD_MS / 1000 + 60 }],
        PostToolUseFailure: [{ hooks: [afterTool], timeout: HOLD_MS / 1000 + 60 }],
      },
      canUseTool: async () => ({ behavior: "deny", message: "Not done: Claude Code asked for a confirmation and nobody is here to give it. Do the same in a simpler way, for example with Edit or Write" }),
      disallowedTools: ["Agent"],
      // Memory lives in ~/.claude (A-65); night commits are in the owner's name, without a Claude signature.
      // The stream stays open while a background command lives, up to 30 minutes: a ready decision would wait for it.
      settings: {
        disableAllHooks: false, autoMemoryEnabled: false, attribution: { commit: "", pr: "" },
        env: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" },
      },
      systemPrompt: { type: "preset", preset: "claude_code", append: APPEND },
      maxTurns: request.limits.maxTurns,
      maxBudgetUsd: request.limits.maxBudgetUsd,
      ...(request.mode === "start" ? {} : { resume: request.sessionId }),
    };

    try {
      const turn = async (prompt: Parameters<LaunchDeps["query"]>[0]["prompt"]) => {
        for await (const message of query({ prompt, options })) {
          if (message.type === "system" && message.subtype === "init") {
            emit({ type: "started", sessionId: message.session_id });
          } else if (message.type === "assistant") {
            messages.add(message.message.id);
            for (const block of message.message.content)
              if (block.type === "text") emit({ type: "progress", text: block.text });
          } else if (message.type === "result") result = message;
        }
      };
      try {
        if (request.mode === "start") await turn(request.prompt);
        else if (request.mode === "continue") await turn(continueText());
        else {
          await turn(noPrompt());
          // The deferred call already ran before the restart: empty input does not continue the turn (ADR-0025).
          if (!result && messages.size === 0 && answer && !signal.aborted) await turn(continueText(answer.verdict));
        }
      } catch (error) {
        // After an error result the SDK throws too: the result already said it all.
        if (!result && !signal.aborted) throw error;
      } finally {
        signal.removeEventListener("abort", abort);
      }

      // The result of a continued session includes past segment costs; if the SDK restarted the count, it is smaller.
      const total = result?.total_cost_usd ?? 0;
      const spent = { costUsd: total >= spentUsd ? total - spentUsd : total, turns: result?.num_turns ?? messages.size };
      if (result?.subtype === "error_max_turns") finish({ type: "stopped", reason: "turns", ...spent });
      else if (result?.subtype === "error_max_budget_usd") finish({ type: "stopped", reason: "budget", ...spent });
      else if (signal.aborted && (result?.subtype !== "success" || result.deferred_tool_use))
        finish({ type: "stopped", reason: "request", ...spent });
      else if (!result) throw new Error("the run ended without a result");
      else if (result.subtype !== "success") fail(result.errors.join("; ") || result.subtype);
      else if (result.is_error || result.terminal_reason === "tool_deferred_unavailable")
        fail(result.result || String(result.terminal_reason));
      else if (result.deferred_tool_use) {
        const { id: toolUseId, name: tool, input } = result.deferred_tool_use;
        // The turn ended; the session must be on disk before the checkpoint.
        await sync();
        const category = deferred.get(toolUseId) ?? "other";
        finish({ type: "deferred", sessionId: result.session_id, toolUseId, tool, input, category, ...spent });
      } else finish({ type: "done", result: result.result, ...spent });
    } catch (error) {
      // whoever called launch makes error from the exception.
      reportSlippedSafely();
      throw error;
    }
  };
}

/** WatchContext of a project on disk: the git file list and file reads are fresh on each call. */
function projectContext(cwd: string): (rules: Rules) => Promise<ProjectContext> {
  return async (rules) => {
    const { stdout } = await promisify(execFile)("git", ["ls-files", "-z"], { cwd, maxBuffer: 64 * 1024 * 1024 });
    const readFile = (path: string): string | null => {
      try {
        return readFileSync(resolve(cwd, path), "utf8");
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        // Other read failures do not mean “no file”: the hook stops the call.
        if (code === "ENOENT" || code === "ENOTDIR") return null;
        throw error;
      }
    };
    const committed = (path: string): string | null => {
      try {
        return execFileSync("git", ["show", `HEAD:./${relative(cwd, resolve(cwd, path))}`], {
          cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024,
        });
      } catch {
        return null; // no HEAD, not in it or git failed: watch counts it as a decision
      }
    };
    return { cwd, rules, tracked: new Set(stdout.split("\0").filter(Boolean)), readFile, committed };
  };
}

/** A run in a real project: watch decides by the state of the cwd folder. */
export function makeProjectLaunch(deps: Pick<LaunchDeps, "query" | "cwd" | "sync">): Launch {
  return makeLaunch({ ...deps, classify, context: projectContext(deps.cwd), drift: (rules) => makeDrift(deps.cwd, rules) });
}

const KEEPALIVE_MS = 15_000;

export function createRunnerServer({ eventsFile, launch }: { eventsFile: string; launch: Launch }): Server {
  const events: RunnerEvent[] = [];
  const listeners = new Set<(event: RunnerEvent) => void>();
  const state: RunnerState = { status: "idle", runId: null, sessionId: null, lastSeq: 0 };
  const spentBySession = new Map<string, number>(); // restored from the events file after a restart
  let current: AbortController | null = null; // the running segment

  function apply(event: RunnerEvent): void {
    events.push(event);
    if (event.runId !== state.runId) state.sessionId = null;
    state.runId = event.runId;
    state.lastSeq = event.seq;
    if ("sessionId" in event) state.sessionId = event.sessionId;
    if ("costUsd" in event && state.sessionId)
      spentBySession.set(state.sessionId, (spentBySession.get(state.sessionId) ?? 0) + event.costUsd);
    state.status = isFinal(event) ? event.type : "running";
  }

  function record(runId: string, event: NewEvent): void {
    const full = RunnerEventSchema.parse({ ...event, seq: state.lastSeq + 1, ts: new Date().toISOString(), runId });
    appendFileSync(eventsFile, `${JSON.stringify(full)}\n`);
    apply(full);
    for (const listener of listeners) listener(full);
  }

  function restore(): void {
    mkdirSync(dirname(eventsFile), { recursive: true });
    if (!existsSync(eventsFile)) return;
    const text = readFileSync(eventsFile, "utf8");
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        apply(RunnerEventSchema.parse(JSON.parse(line)));
      } catch {
        console.error(`${eventsFile}: broken line skipped`);
      }
    }
    // A cut record must not merge with the next one.
    if (text && !text.endsWith("\n")) appendFileSync(eventsFile, "\n");
    // The process died mid-segment: else deputy would wait for it forever.
    if (state.status === "running" && state.runId) record(state.runId, { type: "error", message: "runner restarted in the middle of a run" });
  }

  function start(request: RunRequest): void {
    // A mark in the file before the 202 reply: else a restart before the first event would miss the accepted run.
    record(request.runId, { type: "progress", text: "run accepted" });
    if (request.mode !== "start") state.sessionId = request.sessionId;
    const controller = new AbortController();
    current = controller;

    // After the final event the segment is closed: resume may arrive before launch returns.
    const emit = (event: NewEvent): void => {
      if (current !== controller) return;
      record(request.runId, event);
      // Only after writing: a result that failed leaves the segment open for error.
      if (isFinal(event)) current = null;
    };
    void (async () => {
      try {
        const spentUsd = request.mode === "start" ? 0 : spentBySession.get(request.sessionId);
        await launch(request, emit, controller.signal, spentUsd);
        emit({ type: "error", message: "the run ended without a result" });
      } catch (error) {
        emit({ type: "error", message: error instanceof Error ? error.message : String(error) });
      }
    })();
  }

  function stream(after: number, res: ServerResponse): void {
    const send = (event: RunnerEvent) => {
      if (event.seq > after) res.write(`${JSON.stringify(event)}\n`);
    };
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.write("\n"); // the first byte at once: Sprite allows 100 seconds for it
    events.forEach(send);
    listeners.add(send);
    const keepalive = setInterval(() => res.write("\n"), KEEPALIVE_MS);
    res.on("close", () => {
      clearInterval(keepalive);
      listeners.delete(send);
    });
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://runner");
    const route = `${req.method} ${url.pathname}`;
    if (route === "POST /run") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return reply(res, 400, { error: "body is not JSON" });
      }
      const request = RunRequestSchema.safeParse(body);
      if (!request.success) return reply(res, 400, { error: request.error.message });
      if (current) return reply(res, 409, { error: "a run is already in progress" });
      start(request.data);
      return reply(res, 202);
    }
    if (route === "POST /stop") {
      if (!current) return reply(res, 409, { error: "nothing is running" });
      current.abort();
      return reply(res, 202);
    }
    if (route === "GET /events") {
      const after = Number(url.searchParams.get("after") ?? 0);
      if (!Number.isInteger(after) || after < 0) return reply(res, 400, { error: "after must be an integer of 0 or more" });
      return stream(after, res);
    }
    if (route === "GET /state") return reply(res, 200, state);
    reply(res, 404, { error: "no such route" });
  }

  restore();
  return createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      console.error(error);
      res.destroy();
    });
  });
}

function isFinal<E extends NewEvent>(event: E): event is Extract<E, { type: "deferred" | "done" | "stopped" | "error" }> {
  return event.type === "deferred" || event.type === "done" || event.type === "stopped" || event.type === "error";
}

function reply(res: ServerResponse, status: number, body?: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body === undefined ? undefined : JSON.stringify(body));
}

if (import.meta.main) {
  // The SPEC §6 port; the variables serve a stand with another folder and the tests.
  const port = Number(process.env.DEPUTY_RUNNER_PORT || 8090);
  const eventsFile = process.env.DEPUTY_EVENTS_FILE || "/opt/deputy/data/events.jsonl";
  const cwd = resolve(process.env.DEPUTY_PROJECT_DIR || join(homedir(), "project"));
  const server = createRunnerServer({ eventsFile, launch: makeProjectLaunch({ query: sdkQuery, cwd }) });
  server.listen(port, () => {
    const address = server.address() as { port: number };
    console.log(`runner: port ${address.port}, project ${cwd}, events ${eventsFile}`);
  });
}
