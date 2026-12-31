import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";
import type { Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { RunRequestSchema, type Classify, type RunRequest } from "../contract.ts";
import { createRunnerServer, makeLaunch, makeProjectLaunch, type Launch, type LaunchDeps, type NewEvent } from "./server.ts";
import { classify as watchClassify } from "./watch.ts";

type Run = { request: RunRequest; emit: (event: NewEvent) => void; signal: AbortSignal; end: (error?: Error) => void };

function eventsFile(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "runner-"));
  t.after(() => rmSync(dir, { recursive: true }));
  return join(dir, "data", "events.jsonl");
}

/** A server with a fake run: the test emits events itself and ends the segment. */
async function serve(t: TestContext, file = eventsFile(t), custom?: Launch) {
  const runs: Run[] = [];
  const launch: Launch = (request, emit, signal) =>
    new Promise((resolve, reject) => {
      runs.push({ request, emit, signal, end: (error) => (error ? reject(error) : resolve()) });
    });
  const server = createRunnerServer({ eventsFile: file, launch: custom ?? launch });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body?: unknown) => {
    const response = await fetch(base + path, {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    await response.arrayBuffer();
    return response.status;
  };
  const state = async () => (await (await fetch(`${base}/state`)).json()) as unknown;
  /** The /events stream line by line; an empty line is a keepalive. */
  const open = async (after: number) => {
    const response = await fetch(`${base}/events?after=${after}`);
    assert.equal(response.status, 200);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    return async () => {
      while (!buffer.includes("\n")) {
        const { value, done } = await reader.read();
        assert.ok(!done, "stream closed");
        buffer += value;
      }
      const line = buffer.slice(0, buffer.indexOf("\n"));
      buffer = buffer.slice(line.length + 1);
      return line && (JSON.parse(line) as { seq: number; type: string; runId: string; message?: string });
    };
  };
  return { base, post, state, open, runs, file };
}

const rules = { apiPaths: [], schemaPaths: [], projectType: "hackathon" };
const limits = { maxTurns: 10, maxBudgetUsd: 1 };
const start = { runId: "r1", rules, limits, mode: "start", prompt: "add Redis" };
const resume = { runId: "r1", rules, limits, mode: "resume", sessionId: "s1", toolUseId: "t1", verdict: { kind: "allow", reason: "" } };
const onward = { runId: "r1", rules, limits, mode: "continue", sessionId: "s1" };
const spent = { costUsd: 0.1, turns: 2 };
const deferred: NewEvent = { type: "deferred", sessionId: "s1", toolUseId: "t1", tool: "Bash", input: {}, category: "dependency", ...spent };

test("POST /run: 202, 409 during a run, /state shows the run", async (t) => {
  const { post, state, runs } = await serve(t);
  assert.deepEqual(await state(), { status: "idle", runId: null, sessionId: null, lastSeq: 0 });
  assert.equal(await post("/run", start), 202);
  assert.deepEqual(runs[0]!.request, start);
  assert.deepEqual(await state(), { status: "running", runId: "r1", sessionId: null, lastSeq: 1 });
  assert.equal(await post("/run", { ...start, runId: "r2" }), 409);
  assert.equal(runs.length, 1);
  runs[0]!.emit({ type: "started", sessionId: "s1" });
  assert.deepEqual(await state(), { status: "running", runId: "r1", sessionId: "s1", lastSeq: 2 });
});

test("body off schema is 400, unknown route is 404, bad after is 400", async (t) => {
  const { base, post, runs } = await serve(t);
  for (const body of ["not json", {}, { ...start, prompt: "" }, { ...resume, verdict: { kind: "yes" } }])
    assert.equal(await post("/run", body), 400);
  assert.equal(runs.length, 0);
  assert.equal(await post("/nope"), 404);
  for (const after of ["-1", "x", "1.5"]) assert.equal((await fetch(`${base}/events?after=${after}`)).status, 400);
});

test("/events: an empty line at once and every 15 seconds, events after N, old and new", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.parse("2026-12-26T00:00:00Z") });
  const { post, open, runs, file } = await serve(t);
  await post("/run", start);
  runs[0]!.emit({ type: "started", sessionId: "s1" });
  runs[0]!.emit({ type: "progress", text: "a" });

  const next = await open(2);
  assert.equal(await next(), "");
  assert.deepEqual(await next(), { seq: 3, ts: "2026-12-26T00:00:00.000Z", runId: "r1", type: "progress", text: "a" });

  t.mock.timers.tick(14_999);
  runs[0]!.emit({ type: "progress", text: "b" });
  assert.equal((await next() as { seq: number }).seq, 4); // no empty line before 15 seconds
  t.mock.timers.tick(1);
  assert.equal(await next(), "");
  t.mock.timers.tick(15_000);
  assert.equal(await next(), "");

  const lines = readFileSync(file, "utf8").trim().split("\n").map((line) => (JSON.parse(line) as { seq: number }).seq);
  assert.deepEqual(lines, [1, 2, 3, 4]);
});

test("/stop: 409 without a run, 202 and a signal during a run, 409 again after stopped", async (t) => {
  const { post, state, runs } = await serve(t);
  assert.equal(await post("/stop"), 409);
  await post("/run", start);
  assert.equal(await post("/stop"), 202);
  assert.equal(runs[0]!.signal.aborted, true);
  runs[0]!.emit({ type: "stopped", reason: "request", ...spent });
  assert.deepEqual(await state(), { status: "stopped", runId: "r1", sessionId: null, lastSeq: 2 });
  assert.equal(await post("/stop"), 409);
});

test("after deferred, resume is 202, the old segment writes no more", async (t) => {
  const { post, state, runs } = await serve(t);
  await post("/run", start);
  runs[0]!.emit(deferred);
  assert.deepEqual(await state(), { status: "deferred", runId: "r1", sessionId: "s1", lastSeq: 2 });
  assert.equal(await post("/run", resume), 202); // the first launch has not returned yet
  runs[0]!.emit({ type: "progress", text: "too late" });
  runs[0]!.end();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await state(), { status: "running", runId: "r1", sessionId: "s1", lastSeq: 3 });
});

test("a run crashed or ended without a result: an error event, the next run is accepted", async (t) => {
  const { post, open, runs } = await serve(t);
  const next = await open(0);
  await next();
  await post("/run", start);
  await next();
  runs[0]!.end(new Error("SDK crashed"));
  assert.equal((await next() as { message: string }).message, "SDK crashed");
  assert.equal(await post("/run", start), 202);
  await next();
  runs[1]!.end();
  assert.equal((await next() as { message: string }).message, "the run ended without a result");
});

test("after a restart the state comes from the file and seq continues", async (t) => {
  const first = await serve(t);
  await first.post("/run", start);
  first.runs[0]!.emit({ type: "started", sessionId: "s1" });
  first.runs[0]!.emit(deferred);

  const second = await serve(t, first.file);
  assert.deepEqual(await second.state(), { status: "deferred", runId: "r1", sessionId: "s1", lastSeq: 3 });
  assert.equal(await second.post("/run", resume), 202);
  second.runs[0]!.emit({ type: "done", result: "done", ...spent });
  const next = await second.open(3);
  await next();
  assert.equal((await next() as { seq: number }).seq, 4);
  assert.equal((await next() as { seq: number }).seq, 5);
});

test("restart in the middle of a run: the cut line is skipped, error is appended", async (t) => {
  t.mock.method(console, "error", () => {});
  const first = await serve(t);
  await first.post("/run", start);
  first.runs[0]!.emit({ type: "started", sessionId: "s1" });
  appendFileSync(first.file, '{"seq":2,"ty');

  const second = await serve(t, first.file);
  assert.deepEqual(await second.state(), { status: "error", runId: "r1", sessionId: "s1", lastSeq: 3 });
  const third = await serve(t, first.file);
  assert.deepEqual(await third.state(), await second.state());
});

test("restart after an accepted run: without started and mid-continuation it is error, seq continues", async (t) => {
  const started = await serve(t);
  await started.post("/run", start);
  const afterStart = await serve(t, started.file);
  assert.deepEqual(await afterStart.state(), { status: "error", runId: "r1", sessionId: null, lastSeq: 2 });

  for (const progress of [false, true]) {
    const first = await serve(t);
    await first.post("/run", start);
    first.runs[0]!.emit(deferred);
    assert.equal(await first.post("/run", resume), 202);
    if (progress) first.runs[1]!.emit({ type: "progress", text: "continuing" });
    const lastSeq = progress ? 5 : 4;

    const second = await serve(t, first.file);
    assert.deepEqual(await second.state(), { status: "error", runId: "r1", sessionId: "s1", lastSeq });
    const next = await second.open(lastSeq - 1);
    await next();
    assert.equal((await next() as { type: string }).type, "error");
  }
});

test("a result off schema: an error event and error status, the next run is accepted", async (t) => {
  const { post, state, runs } = await serve(t);
  await post("/run", start);
  const { emit, end } = runs[0]!;
  assert.throws(() => emit({ type: "done", ...spent } as unknown as NewEvent));
  end(new Error("result was not written"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await state(), { status: "error", runId: "r1", sessionId: null, lastSeq: 2 });
  assert.equal(await post("/stop"), 409);
  assert.equal(await post("/run", start), 202);
});

// --- running Claude on a fake query

type Call = { id: string; name: string; input: unknown };
type Script = { calls?: Call[]; result?: Record<string, unknown>; fail?: Error; stop?: boolean; reject?: string };

const bash = (id: string, command: string): Call => ({ id, name: "Bash", input: { command } });
const question: Call = { id: "q1", name: "AskUserQuestion", input: { questions: [{ question: "Database?" }] } };

const classify: Classify = ({ tool, input }) => {
  if (tool === "AskUserQuestion") return "question";
  const { command } = input as { command: string };
  if (command.startsWith("git push")) return "irreversible";
  return command.startsWith("npm i ") ? "dependency" : null;
};

/** One segment: query runs calls through the PreToolUse hook and ends the turn on defer, like Claude Code. */
async function segment(request: object, script: Script = {}, deps: Partial<LaunchDeps> = {}, spentUsd?: number) {
  const events: NewEvent[] = [];
  const order: string[] = [];
  const outputs: Record<string, unknown> = {};
  let options!: Options;
  const prompts: unknown[] = [];
  const stop = new AbortController();

  async function* fake(params: { prompt: string | AsyncIterable<SDKUserMessage>; options: Options }) {
    options = params.options;
    if (typeof params.prompt === "string") prompts.push(params.prompt);
    else for await (const item of params.prompt) prompts.push(item);
    const message = (value: object) => value as unknown as SDKMessage;
    yield message({ type: "system", subtype: "init", session_id: "s1" });
    yield message({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: "doing it" }] } });
    let pause: Call | undefined;
    for (const call of script.calls ?? []) {
      const hook = options.hooks!.PreToolUse![0]!.hooks[0]!;
      const input = { hook_event_name: "PreToolUse", tool_name: call.name, tool_input: call.input, tool_use_id: call.id };
      const output = await hook(input as never, call.id, { signal: stop.signal });
      outputs[call.id] = "hookSpecificOutput" in output ? output.hookSpecificOutput : output;
      if ((outputs[call.id] as { permissionDecision?: string }).permissionDecision !== "defer") continue;
      pause = call;
      break;
    }
    if (script.stop) stop.abort(); // POST /stop in the middle of a turn
    if (options.abortController!.signal.aborted) throw new Error("interrupted");
    order.push("end of turn");
    yield message({
      type: "result", subtype: "success", is_error: false, result: "done", session_id: "s1", total_cost_usd: 0.5,
      num_turns: 3, deferred_tool_use: pause, ...script.result,
    });
    if (script.fail) throw script.fail;
  }

  const launch = makeLaunch({
    query: fake,
    classify,
    cwd: "/app",
    context: (given) => ({ cwd: "/app", rules: given, tracked: new Set<string>(), readFile: () => null }),
    sync: async () => void order.push("sync"),
    drift: () => ({ changed: () => [], accept: () => {} }), // drift check: covered by AC-20 tests on a real repo
    ...deps,
  });
  const emit = (event: NewEvent) => {
    if (event.type === script.reject) throw new Error("event was not written");
    events.push(event);
    order.push(event.type);
  };
  const run = launch(RunRequestSchema.parse(request), emit, stop.signal, spentUsd);
  return { run, events, order, outputs, prompts, options: () => options };
}

async function finished(...args: Parameters<typeof segment>) {
  const done = await segment(...args);
  await done.run;
  return { ...done, options: done.options(), last: done.events.at(-1)! };
}

const APPEND =
  "The owner is not answering right now. A hook denial is the owner's decision: do not repeat the call or work around " +
  "the ban, choose another way yourself and finish the task. Ask only through AskUserQuestion, do not end your turn with " +
  "a question or a list of options. Change files directly in the project folder: edits made in a copy or another worktree " +
  "bypass the owner's decisions. Change project files with the Edit and Write tools, not with scripts in Bash (python, " +
  "sed, heredoc). Reply in the language of the task";
const CONTINUE =
  "The work was interrupted by a machine restart. Check what is already done and continue the task from where it stopped";

/** The first query returns the stream first, the second a normal turn with a result. */
function twoTurns(first: (options: Options) => AsyncIterable<SDKMessage>) {
  const calls: { prompts: unknown[]; options: Options }[] = [];
  const query: LaunchDeps["query"] = async function* ({ prompt, options }) {
    const prompts: unknown[] = [];
    if (typeof prompt === "string") prompts.push(prompt);
    else for await (const item of prompt) prompts.push(item);
    calls.push({ prompts, options });
    yield { type: "system", subtype: "init", session_id: "s1" } as unknown as SDKMessage;
    if (calls.length === 1) return yield* first(options);
    yield { type: "assistant", message: { id: "m2", content: [{ type: "text", text: "continuing" }] } } as unknown as SDKMessage;
    yield {
      type: "result", subtype: "success", is_error: false, result: "done", session_id: "s1", total_cost_usd: 0.5,
      num_turns: 2,
    } as unknown as SDKMessage;
  };
  return { query, calls };
}

async function* silence(): AsyncGenerator<SDKMessage> {
  yield* [];
}

test("resume with no messages and no result: a second query with text and the same resume in the same segment", async () => {
  const { query, calls } = twoTurns(silence);
  const { events } = await finished(resume, {}, { query }, 0.2);
  assert.deepEqual(calls.map((call) => call.prompts), [[], [CONTINUE]]);
  assert.deepEqual(calls.map((call) => call.options.resume), ["s1", "s1"]);
  assert.deepEqual(calls.map((call) => call.options.systemPrompt), Array(2).fill({ type: "preset", preset: "claude_code", append: APPEND }));
  assert.deepEqual(events, [
    { type: "started", sessionId: "s1" }, { type: "started", sessionId: "s1" }, { type: "progress", text: "continuing" },
    { type: "done", result: "done", costUsd: 0.3, turns: 2 },
  ]);
});

test("continuation text: deny, hold and answer have the reason and answer, allow does not", async () => {
  const cases = [
    [{ kind: "allow", reason: "allowed" }, CONTINUE],
    [{ kind: "deny", reason: "no Redis" }, `${CONTINUE}.\nThe interrupted call was denied: no Redis`],
    [{ kind: "hold", reason: "until morning" }, `${CONTINUE}.\nThe interrupted call was denied: until morning`],
    [
      { kind: "answer", reason: "by the card", answers: { "Database?": "Postgres", "Cache?": ["Redis", "Memcached"] } },
      `${CONTINUE}.\nAnswer to the interrupted question: Database? — Postgres\nCache? — Redis, Memcached\nby the card`,
    ],
  ] as const;
  for (const [verdict, text] of cases) {
    const { query, calls } = twoTurns(silence);
    await finished({ ...resume, verdict }, {}, { query });
    assert.deepEqual(calls[1]!.prompts, [text]);
  }
});

test("no second query: the hook took the answer, a message came, there was /stop or an error", async () => {
  const taken = twoTurns(async function* (options) {
    yield* [];
    const hooked = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm i redis" }, tool_use_id: "t1" };
    await options.hooks!.PreToolUse![0]!.hooks[0]!(hooked as never, "t1", { signal: options.abortController!.signal });
  });
  await assert.rejects((await segment(resume, {}, { query: taken.query })).run, /without a result/);
  const spoke = twoTurns(async function* () {
    yield { type: "assistant", message: { id: "m1", content: [] } } as unknown as SDKMessage;
  });
  await assert.rejects((await segment(resume, {}, { query: spoke.query })).run, /without a result/);
  const thrown = twoTurns(async function* () {
    yield* [];
    throw new Error("connection lost");
  });
  await assert.rejects((await segment(resume, {}, { query: thrown.query })).run, /connection lost/);
  const failed = twoTurns(async function* () {
    yield { type: "result", subtype: "error_during_execution", errors: ["failure"] } as unknown as SDKMessage;
  });
  assert.equal((await finished(resume, {}, { query: failed.query })).last.type, "error");
  // POST /stop during an empty turn.
  const stop = new AbortController();
  const stopped = twoTurns(async function* () {
    yield* [];
    stop.abort();
  });
  const launch = makeLaunch({
    query: stopped.query, classify, cwd: "/app",
    context: (given) => ({ cwd: "/app", rules: given, tracked: new Set<string>(), readFile: () => null }),
    drift: () => ({ changed: () => [], accept: () => {} }),
  });
  const events: NewEvent[] = [];
  await launch(RunRequestSchema.parse(resume), (event) => events.push(event), stop.signal);
  assert.equal(events.at(-1)!.type, "stopped");
  for (const { calls } of [taken, spoke, thrown, failed, stopped]) assert.equal(calls.length, 1);
});

test("continue: one query with text and resume, cost is minus the past segments", async () => {
  const { prompts, options, last } = await finished(onward, {}, {}, 0.2);
  assert.deepEqual(prompts, [CONTINUE]);
  assert.equal(options.resume, "s1");
  assert.equal(options.permissionMode, "bypassPermissions");
  assert.deepEqual(options.systemPrompt, { type: "preset", preset: "claude_code", append: APPEND });
  assert.equal((last as { costUsd: number }).costUsd, 0.3);

  const silent = twoTurns(silence);
  await assert.rejects((await segment(onward, {}, { query: silent.query })).run, /without a result/);
  assert.equal(silent.calls.length, 1);
});

const decisionOf = (output: unknown) => (output as { permissionDecision?: string }).permissionDecision;

test("run: all SPEC §6 parameters, limits from the request", async () => {
  const { options, prompts } = await finished(start);
  assert.deepEqual(prompts, ["add Redis"]);
  assert.equal(options.cwd, "/app");
  assert.equal(options.permissionMode, "bypassPermissions");
  assert.equal(options.allowDangerouslySkipPermissions, true);
  assert.equal(options.hooks!.PreToolUse![0]!.onFailure, "block");
  assert.deepEqual(options.disallowedTools, ["Agent"]);
  assert.deepEqual(options.settings, {
    disableAllHooks: false, autoMemoryEnabled: false, attribution: { commit: "", pr: "" },
    env: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" },
  });
  assert.deepEqual(options.systemPrompt, { type: "preset", preset: "claude_code", append: APPEND });
  assert.equal(options.maxTurns, 10);
  assert.equal(options.maxBudgetUsd, 1);
  assert.equal(options.resume, undefined);
  const denied = await options.canUseTool!("Bash", {}, {} as never);
  assert.deepEqual(denied, {
    behavior: "deny",
    message: "Not done: Claude Code asked for a confirmation and nobody is here to give it. Do the same in a simpler way, for example with Edit or Write",
  });
});

test("a non-decision passes, a decision is defer, deferred after the end of turn and sync", async () => {
  const { outputs, events, order, last } = await finished(start, { calls: [bash("t0", "ls"), bash("t1", "npm i redis")] });
  assert.deepEqual(outputs.t0, {});
  assert.equal(decisionOf(outputs.t1), "defer");
  assert.deepEqual(order.slice(-3), ["end of turn", "sync", "deferred"]);
  assert.deepEqual(events.slice(0, 2), [{ type: "started", sessionId: "s1" }, { type: "progress", text: "doing it" }]);
  assert.deepEqual(last, {
    type: "deferred", sessionId: "s1", toolUseId: "t1", tool: "Bash", input: { command: "npm i redis" },
    category: "dependency", costUsd: 0.5, turns: 3,
  });
});

test("sync failed: deferred is not sent", async () => {
  const { run, events } = await segment(start, { calls: [bash("t1", "npm i redis")] }, {
    sync: async () => { throw new Error("disk"); },
  });
  await assert.rejects(run, /disk/);
  assert.ok(events.every((event) => event.type !== "deferred"));
});

test("git push: deny and held without a pause, even with an allowing answer", async () => {
  for (const request of [start, resume]) {
    const { outputs, events, last } = await finished(request, { calls: [bash("t1", "git push origin main"), bash("t2", "ls")] });
    assert.equal(decisionOf(outputs.t1), "deny");
    assert.deepEqual(outputs.t2, {});
    assert.deepEqual(events.find((event) => event.type === "held"), {
      type: "held", tool: "Bash", input: { command: "git push origin main" },
      reason: "Not done: this can’t be undone or touches the settings of Claude or Deputy, so it waits for the owner",
    });
    assert.equal(last.type, "done");
  }
});

test("reading ~/.claude is a refusal without held; writing there and git push are held (ADR-0032)", async () => {
  const read = bash("t1", "cat ~/.claude/settings.json");
  const file = { id: "t2", name: "Read", input: { file_path: join(homedir(), ".claude", "settings.json") } };
  const { outputs, events, last } = await finished(start, { calls: [read, file] }, { classify: watchClassify });
  for (const id of ["t1", "t2"])
    assert.deepEqual(outputs[id], {
      hookEventName: "PreToolUse", permissionDecision: "deny",
      permissionDecisionReason: "Not available: the settings of Claude and Deputy on this machine are closed, even for reading. Run the rest without them",
    });
  assert.ok(events.every((event) => event.type !== "held"));
  assert.equal(last.type, "done");

  for (const command of ["git push origin main", "echo {} > ~/.claude/settings.json"]) {
    const changed = await finished(start, { calls: [bash("t1", command)] }, { classify: watchClassify });
    assert.equal(decisionOf(changed.outputs.t1), "deny");
    assert.ok(changed.events.some((event) => event.type === "held"), command);
  }
});

test("an onlyReads failure keeps held (INV-16)", async (t) => {
  t.mock.method(console, "error", () => {});
  const onlyReads = () => { throw new Error("onlyReads"); };
  const { outputs, events } = await finished(start, { calls: [bash("t1", "cat ~/.claude/settings.json")] }, { classify: watchClassify, onlyReads });
  assert.equal(decisionOf(outputs.t1), "deny");
  assert.ok(events.some((event) => event.type === "held"));
});

test("continuation: empty generator, mode set anew, the answer once and only to its toolUseId", async () => {
  const calls = [bash("t9", "npm i ioredis"), bash("t1", "npm i redis")];
  const other = await finished(resume, { calls });
  assert.deepEqual(other.prompts, []);
  assert.equal(other.options.resume, "s1");
  assert.equal(other.options.permissionMode, "bypassPermissions");
  assert.equal(decisionOf(other.outputs.t9), "defer"); // another call is a new decision

  const twice = await finished(resume, { calls: [bash("t1", "npm i redis"), bash("t1", "npm i redis")] });
  assert.equal(decisionOf(twice.outputs.t1), "defer"); // the second time the same id gets no answer
  assert.equal(twice.last.type, "deferred");
  const once = await finished(resume, { calls: [bash("t1", "npm i redis")] });
  assert.equal(decisionOf(once.outputs.t1), "allow");
});

test("hook reply: deny and hold are deny with a reason, answer is allow with questions and answers", async () => {
  for (const kind of ["deny", "hold"]) {
    const { outputs } = await finished({ ...resume, verdict: { kind, reason: "not allowed" } }, { calls: [bash("t1", "npm i redis")] });
    assert.deepEqual(outputs.t1, { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "not allowed" });
  }
  const verdict = { kind: "answer", reason: "by the card", answers: { "Database?": "Postgres" } };
  const { outputs } = await finished({ ...resume, toolUseId: "q1", verdict }, { calls: [question] });
  assert.deepEqual(outputs.q1, {
    hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "by the card",
    updatedInput: { questions: [{ question: "Database?" }], answers: { "Database?": "Postgres" } },
  });
});

test("hook reply: an allowed background call is the same, but not in the background and with the maximum timeout", async () => {
  const call = { id: "t1", name: "Bash", input: { command: "npm i redis", run_in_background: true } };
  const { outputs } = await finished(resume, { calls: [call] });
  const { updatedInput, ...rest } = outputs.t1 as { updatedInput: { command: string } };
  assert.deepEqual(rest, { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "" });
  const { command, ...params } = updatedInput;
  assert.match(command, /^exec 9>>'.+'\nnpm i redis$/);
  assert.deepEqual(params, { run_in_background: false, timeout: 600_000 });
});

test("hook reply: an allowed command gets the maximum timeout unless it names its own", async () => {
  for (const [own, expected] of [[{}, 600_000], [{ timeout: 5_000 }, 5_000]] as const) {
    const call = { id: "t1", name: "Bash", input: { command: "npm i redis", ...own } };
    const { outputs } = await finished(resume, { calls: [call] });
    assert.equal((outputs.t1 as { updatedInput: { timeout: number } }).updatedInput.timeout, expected);
  }
});

test("hook reply: a multiSelect array of options goes as one comma-separated string", async () => {
  const answers = { "Cache?": ["Redis", "Memcached"], "Database?": "Postgres" };
  const verdict = { kind: "answer", reason: "redo", answers };
  const { outputs } = await finished({ ...resume, toolUseId: "q1", verdict }, { calls: [question] });
  const { updatedInput } = outputs.q1 as { updatedInput: { answers: unknown } };
  assert.deepEqual(updatedInput.answers, { "Cache?": "Redis, Memcached", "Database?": "Postgres" });
});

test("a failure in the check stops the call instead of allowing it, also with a ready answer", async (t) => {
  t.mock.method(console, "error", () => {});
  const broken: Partial<LaunchDeps>[] = [
    { classify: () => { throw new Error("classify"); } },
    { context: async () => { throw new Error("git"); } },
  ];
  for (const deps of broken) {
    const { outputs, events } = await finished(resume, { calls: [bash("t1", "npm i redis")] }, deps);
    assert.equal(decisionOf(outputs.t1), "deny");
    assert.ok(events.some((event) => event.type === "held"));
  }
});

test("segment limits give stopped with a reason, any other failure gives error", async () => {
  const limit = (subtype: string) => ({ result: { subtype, errors: [] }, fail: new Error("exit 1") });
  assert.deepEqual((await finished(start, limit("error_max_turns"))).last, { type: "stopped", reason: "turns", costUsd: 0.5, turns: 3 });
  assert.deepEqual((await finished(start, limit("error_max_budget_usd"))).last, { type: "stopped", reason: "budget", costUsd: 0.5, turns: 3 });
  assert.deepEqual((await finished(start, limit("error_during_execution"))).last, { type: "error", message: "error_during_execution" });
  const api = await finished(start, { result: { is_error: true, result: "API 529" } });
  assert.deepEqual(api.last, { type: "error", message: "API 529" });
  const gone = await finished(resume, { result: { result: "", terminal_reason: "tool_deferred_unavailable" } });
  assert.deepEqual(gone.last, { type: "error", message: "tool_deferred_unavailable" });
});

test("cost is per segment: past ones are subtracted, a restarted count is taken as is", async () => {
  assert.equal(((await finished(resume, {}, {}, 0.2)).last as { costUsd: number }).costUsd, 0.3);
  assert.equal(((await finished(resume, {}, {}, 0.7)).last as { costUsd: number }).costUsd, 0.5);
});

test("POST /stop interrupts the turn: stopped with reason request, turns counted by replies", async () => {
  const { last } = await finished(start, { stop: true });
  assert.deepEqual(last, { type: "stopped", reason: "request", costUsd: 0, turns: 1 });
});

test("the service passes the cost of past session segments to the run, also after a restart", async (t) => {
  const path = eventsFile(t);
  const seen: (number | undefined)[] = [];
  const launch: Launch = async (request, emit, _signal, spentUsd) => {
    seen.push(spentUsd);
    emit({ type: "started", sessionId: "s1" });
    emit({ type: "done", result: "ok", costUsd: 0.25, turns: 1 });
  };
  for (const [index, request] of [start, resume, onward].entries()) {
    const server = await serve(t, path, launch);
    await server.post("/run", { ...request, runId: `r${index}` });
    assert.deepEqual(await server.state(), { status: "done", runId: `r${index}`, sessionId: "s1", lastSeq: 3 * (index + 1) });
  }
  assert.deepEqual(seen, [0, 0.25, 0.5]);
});

test("real project: npm i ioredis is deferred with dependency, npm ci and a scripts edit are not", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "project-"));
  t.after(() => rmSync(cwd, { recursive: true }));
  const manifest = JSON.stringify({ name: "app", dependencies: { pg: "^8.0.0" } });
  writeFileSync(join(cwd, "package.json"), manifest);
  execFileSync("git", ["init", "-q"], { cwd });
  execFileSync("git", ["add", "package.json"], { cwd });

  /** One tool call: the hook pause becomes deferred_tool_use of the result, as in the SDK. */
  async function run(tool_name: string, tool_input: Record<string, unknown>) {
    const events: NewEvent[] = [];
    const query: LaunchDeps["query"] = async function* ({ options }) {
      const [hook] = options.hooks!.PreToolUse![0]!.hooks;
      const hooked = { hook_event_name: "PreToolUse", tool_name, tool_input, tool_use_id: "t1" };
      const output = await hook!(hooked as never, "t1", { signal: options.abortController!.signal });
      const { permissionDecision } = (output as { hookSpecificOutput?: { permissionDecision: string } }).hookSpecificOutput ?? {};
      const deferred_tool_use = permissionDecision === "defer" ? { id: "t1", name: tool_name, input: tool_input } : undefined;
      yield {
        type: "result", subtype: "success", is_error: false, result: "done", session_id: "s1", total_cost_usd: 0,
        num_turns: 1, deferred_tool_use,
      } as unknown as SDKMessage;
    };
    const launch = makeProjectLaunch({ query, cwd, sync: async () => {} });
    await launch(RunRequestSchema.parse(start), (event) => events.push(event), new AbortController().signal);
    return events.at(-1) as { type: string; category?: string };
  }

  const added = await run("Bash", { command: "npm i ioredis" });
  assert.deepEqual([added.type, added.category], ["deferred", "dependency"]);
  assert.equal((await run("Bash", { command: "npm ci" })).type, "done");
  // The decision uses the file content before the edit and the list of files under git.
  const edit = (old_string: string, new_string: string) =>
    run("Edit", { file_path: join(cwd, "package.json"), old_string, new_string });
  assert.equal((await edit('"name":"app"', '"name":"shop"')).type, "done");
  assert.equal((await edit('"pg"', '"mysql"')).category, "dependency");
  assert.equal((await run("Bash", { command: "rm package.json" })).category, "delete");
  writeFileSync(join(cwd, "notes.txt"), "");
  assert.equal((await run("Bash", { command: "rm notes.txt" })).type, "done");
  // The file was added to git after earlier calls: the list is read again.
  execFileSync("git", ["add", "notes.txt"], { cwd });
  assert.equal((await run("Bash", { command: "rm notes.txt" })).category, "delete");
});

/** One `Edit` through the hooks of a real project: `head` is committed, `disk` is on disk at segment start. */
async function editSegment(t: TestContext, { file, head, disk, old_string, new_string, sneaked }: {
  file: string; head: string; disk: string; old_string: string; new_string: string; sneaked?: string;
}) {
  const cwd = mkdtempSync(join(tmpdir(), "project-"));
  t.after(() => rmSync(cwd, { recursive: true }));
  const path = join(cwd, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, head);
  execFileSync("git", ["init", "-q"], { cwd });
  execFileSync("git", ["add", "-A"], { cwd });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"], { cwd });
  writeFileSync(path, disk);

  const events: NewEvent[] = [];
  const query: LaunchDeps["query"] = async function* ({ options }) {
    const signal = options.abortController!.signal;
    if (sneaked !== undefined) writeFileSync(path, sneaked); // a change past the filter, before the edit
    const call = { tool_name: "Edit", tool_use_id: "t1", tool_input: { file_path: path, old_string, new_string } };
    const hook = (name: "PreToolUse" | "PostToolUse") =>
      options.hooks![name]![0]!.hooks[0]!({ ...call, hook_event_name: name } as never, "t1", { signal });
    assert.deepEqual(await hook("PreToolUse"), {});
    writeFileSync(path, (sneaked ?? disk).replace(old_string, new_string));
    await hook("PostToolUse");
    yield {
      type: "result", subtype: "success", is_error: false, result: "done", session_id: "s1", total_cost_usd: 0,
      num_turns: 1,
    } as unknown as SDKMessage;
  };
  const rules = { ...start.rules, apiPaths: ["api"] };
  await makeProjectLaunch({ query, cwd, sync: async () => {} })(
    RunRequestSchema.parse({ ...start, rules }), (event) => events.push(event), new AbortController().signal);
  return events.map((event) => event.type);
}

const apiEdit = {
  file: "api/orders.ts", head: "export const answer = { id };\n", disk: "export const answer = { id, customerName };\n",
  old_string: "id, customerName", new_string: "id",
};

test("real project: undoing an uncommitted API edit is not deferred and not reported as drift", async (t) => {
  assert.deepEqual(await editSegment(t, apiEdit), ["done"]);
});

test("real project: removing an uncommitted service outside apiPaths is still reported as slipped", async (t) => {
  const head = "services:\n  app:\n    image: a\n";
  const cache = "  cache:\n    image: redis\n";
  const types = await editSegment(t, {
    file: "compose.prod.yml", head, disk: `${head}${cache}`, old_string: cache, new_string: "",
  });
  assert.deepEqual(types, ["slipped", "done"]);
});

test("real project: a file that already slipped stays reported after an undoing edit", async (t) => {
  const types = await editSegment(t, {
    ...apiEdit, sneaked: "export const answer = { id, customerName };\nexport const extra = 1;\n",
  });
  assert.deepEqual(types, ["slipped", "done"]);
});

// --- drift check after a step (AC-20): real drift, watch and git repo, only query is fake

/** A tool call in the project: command really runs, a non-zero exit is PostToolUseFailure. */
type Step = { id: string; command: string; interrupted?: boolean; background?: boolean };

function gitProject(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "project-"));
  t.after(() => rmSync(cwd, { recursive: true }));
  mkdirSync(join(cwd, "migrations"));
  writeFileSync(join(cwd, "migrations/001.sql"), "create table users (id int);\n");
  writeFileSync(join(cwd, "package.json"), '{"dependencies":{}}\n');
  execFileSync("git", ["init", "-q"], { cwd });
  execFileSync("git", ["add", "-A"], { cwd });

  return async (steps: Step[], request: object = start, result: object = {}, fail?: Error) => {
    const events: NewEvent[] = [];
    const demands: (string | undefined)[] = [];
    const query: LaunchDeps["query"] = async function* ({ options }) {
      const signal = options.abortController!.signal;
      let deferred_tool_use: object | undefined;
      for (const { id, command, interrupted, background } of steps) {
        const call = { tool_name: "Bash", tool_input: { command, run_in_background: background }, tool_use_id: id };
        const hook = (name: "PreToolUse" | "PostToolUse" | "PostToolUseFailure") =>
          options.hooks![name]![0]!.hooks[0]!({ ...call, hook_event_name: name } as never, id, { signal });
        const before = await hook("PreToolUse");
        const { permissionDecision, updatedInput } =
          (before as { hookSpecificOutput?: { permissionDecision: string; updatedInput?: typeof call.tool_input } })
            .hookSpecificOutput ?? {};
        if (permissionDecision === "defer") {
          deferred_tool_use = { id, name: "Bash", input: call.tool_input };
          break;
        }
        // Like Claude Code: a background command gets PostToolUse at start, before its changes.
        const early = (updatedInput ?? call.tool_input).run_in_background ? await hook("PostToolUse") : undefined;
        const { status } = spawnSync("sh", ["-c", (updatedInput ?? call.tool_input).command], { cwd, stdio: "ignore" });
        if (interrupted) continue; // interrupted mid-command: no hook after the call
        const after = early ?? (await hook(status === 0 ? "PostToolUse" : "PostToolUseFailure"));
        demands.push((after as { hookSpecificOutput?: { additionalContext?: string } }).hookSpecificOutput?.additionalContext);
      }
      if (fail) throw fail;
      yield {
        type: "result", subtype: "success", is_error: false, result: "done", session_id: "s1", total_cost_usd: 0,
        num_turns: 1, deferred_tool_use, ...result,
      } as unknown as SDKMessage;
    };
    const launch = makeProjectLaunch({ query, cwd, sync: async () => {} });
    const guarded = { ...rules, schemaPaths: ["migrations"] };
    const thrown: unknown = await launch(
      RunRequestSchema.parse({ ...request, rules: guarded }), (event) => events.push(event), new AbortController().signal,
    ).then(() => undefined, (error: unknown) => error);
    return { events, demands, thrown, types: events.map((event) => event.type) };
  };
}

const sneaky = { id: "t2", command: "perl -pi -e s/int/bigint/ migrations/001.sql" };

test("AC-20: perl past the filter: drift and one demand to restore, slipped before done, then accepted", async (t) => {
  const run = gitProject(t);
  const { events, demands, types } = await run([sneaky, { id: "t3", command: "ls" }]);
  assert.deepEqual(types, ["drift", "slipped", "done"]);
  assert.deepEqual(events.slice(0, 2), [
    { type: "drift", files: ["migrations/001.sql"] },
    { type: "slipped", files: ["migrations/001.sql"] },
  ]);
  assert.match(demands[0]!, /migrations\/001\.sql/);
  assert.equal(demands[1], undefined);
  assert.deepEqual((await run([{ id: "t4", command: "ls" }])).types, ["done"]);
});

test("AC-20: file restored: no slipped; changed again: drift again", async (t) => {
  const run = gitProject(t);
  const revert = { id: "t3", command: "git checkout -q -- migrations" };
  assert.deepEqual((await run([sneaky, revert])).types, ["drift", "done"]);
  assert.deepEqual((await run([sneaky, revert, { ...sneaky, id: "t4" }, revert])).types, ["drift", "drift", "done"]);
});

test("AC-20: a command changed a file and failed: drift too", async (t) => {
  const { types, demands } = await gitProject(t)([{ id: "t2", command: `${sneaky.command} && false` }]);
  assert.deepEqual(types, ["drift", "slipped", "done"]);
  assert.match(demands[0]!, /001\.sql/);
});

test("AC-20: the change of an allowed decision is accepted, the next one past the filter is not", async (t) => {
  // the test needs no npm: a shell function writes the manifest, and watch sees a real command.
  const offline = { id: "t1", command: `npm() { echo '{"dependencies":{"redis":"5"}}' > package.json; }\nnpm i redis` };
  for (const interrupted of [false, true]) {
    const run = gitProject(t);
    assert.deepEqual((await run([{ ...offline, interrupted }], resume)).types, ["done"]);
  }
  const { events, types } = await gitProject(t)([offline, sneaky], resume);
  assert.deepEqual(types, ["drift", "slipped", "done"]);
  assert.deepEqual(events[0], { type: "drift", files: ["migrations/001.sql"] });
});

test("AC-20: an allowed background command runs in the foreground: its change is accepted, not drift", async (t) => {
  const command = `npm() { echo '{"dependencies":{"redis":"5"}}' > package.json; }\nnpm i redis`;
  const { types } = await gitProject(t)([{ id: "t1", command, background: true }, { id: "t3", command: "ls" }], resume);
  assert.deepEqual(types, ["done"]);
});

const linux = { skip: process.platform !== "linux" && "waiting for child processes uses /proc" };

test("AC-20: an allowed command that the shell itself backgrounds is awaited: the change is accepted, not drift", linux, async (t) => {
  // Output goes to a file: without waiting the shell would exit at once and the manifest change after PostToolUse.
  const write = `sleep 0.3; echo "{\\"dependencies\\":{\\"redis\\":\\"5\\"}}" > package.json`;
  const npm = `npm() { ${write}; }`;
  for (const command of [
    `${npm}\nnpm i redis >log 2>&1 &`,
    `${npm}\nnpm i redis >log 2>&1 &\nexit 0`,
    `${npm}\n( npm i redis >log 2>&1 & )`,
    `${npm}\ntrap 'true' EXIT\nnpm i redis >log 2>&1 &`,
    `sh -c '{ ${write}; } >log 2>&1 &'`,
    `setsid -f sh -c '${write}' >log 2>&1`,
  ]) {
    const run = gitProject(t);
    // t3 waits longer than the job: without waiting in t1 it would get the change as drift.
    const { types } = await run([{ id: "t1", command }, { id: "t3", command: "sleep 0.6" }], resume);
    assert.deepEqual(types, ["done"], command);
  }
});

test("AC-20: slipped is sent before deferred and stopped", async (t) => {
  const paused = await gitProject(t)([sneaky, { id: "t3", command: "npm i redis" }]);
  assert.deepEqual(paused.types, ["drift", "slipped", "deferred"]);
  const limited = await gitProject(t)([sneaky], start, { subtype: "error_max_turns", errors: [] });
  assert.deepEqual(limited.types, ["drift", "slipped", "stopped"]);
});

test("AC-20: SDK result with an error: drift, slipped, error; the next segment does not report it again", async (t) => {
  for (const result of [{ subtype: "error_during_execution", errors: ["failure"] }, { is_error: true, result: "failure" },
    { terminal_reason: "tool_deferred_unavailable", result: "failure" }]) {
    const run = gitProject(t);
    const { events, types } = await run([sneaky], start, result);
    assert.deepEqual(types, ["drift", "slipped", "error"]);
    assert.deepEqual(events.slice(1), [{ type: "slipped", files: ["migrations/001.sql"] }, { type: "error", message: "failure" }]);
    assert.deepEqual((await run([{ id: "t4", command: "ls" }])).types, ["done"]);
  }
});

test("AC-20: an exception from query: slipped is sent, the exception reaches the caller", async (t) => {
  const run = gitProject(t);
  const fail = new Error("connection lost");
  const { types, thrown } = await run([sneaky], start, {}, fail);
  assert.deepEqual(types, ["drift", "slipped"]); // the service makes error from the exception
  assert.equal(thrown, fail);
  assert.deepEqual((await run([{ id: "t4", command: "ls" }])).types, ["done"]);
});

/** A drift check that has something to report. */
const dirty = (): LaunchDeps["drift"] => () => ({ changed: () => ["a.sql"], accept: () => {} });

test("AC-20: stream ends without a result: slipped before the exception", async () => {
  const silent: LaunchDeps["query"] = async function* () {};
  const { run, events } = await segment(start, {}, { query: silent, drift: dirty() });
  await assert.rejects(run, /without a result/);
  assert.deepEqual(events, [{ type: "slipped", files: ["a.sql"] }]);
});

test("AC-20: a drift check failure does not swallow error or change its text", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const broken: LaunchDeps["drift"] = () => ({
    changed: () => {
      throw new Error("git is broken");
    },
    accept: () => {},
  });
  const api = await finished(start, { result: { is_error: true, result: "API 529" } }, { drift: broken });
  assert.deepEqual(api.last, { type: "error", message: "API 529" });
  const cut: LaunchDeps["query"] = () => {
    throw new Error("connection lost");
  };
  await assert.rejects((await segment(start, {}, { query: cut, drift: broken })).run, /connection lost/);
  assert.equal(logged.mock.callCount(), 2);
});

test("AC-20: a failure after slipped does not repeat it", async () => {
  const { run, events } = await segment(start, { reject: "done" }, { drift: dirty() });
  await assert.rejects(run, /was not written/);
  assert.deepEqual(events.filter((event) => event.type === "slipped"), [{ type: "slipped", files: ["a.sql"] }]);
});

test("process: node src/runner/server.ts listens on the port and writes to the file from the environment", async (t) => {
  const file = eventsFile(t);
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const child = spawn(process.execPath, ["src/runner/server.ts"], {
    cwd: root,
    env: { ...process.env, DEPUTY_RUNNER_PORT: "0", DEPUTY_EVENTS_FILE: file, DEPUTY_PROJECT_DIR: tmpdir() },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => child.kill());
  const exited = once(child, "exit").then(() => assert.fail("the process exited before it started"));
  const [line] = (await Promise.race([once(child.stdout, "data"), exited])) as [Buffer];
  const port = /port (\d+)/.exec(String(line))![1];
  const state = await (await fetch(`http://127.0.0.1:${port}/state`)).json();
  assert.deepEqual(state, { status: "idle", runId: null, sessionId: null, lastSeq: 0 });
  exited.catch(() => {}); // from here the exit is our kill
});
