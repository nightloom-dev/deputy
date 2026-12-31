import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { mock, test, type TestContext } from "node:test";
import {
  RunnerEventSchema, type Decide, type RunnerEvent, type RunnerState, type RunRequest, type Sprites,
} from "../contract.ts";
import { openDb } from "./db.ts";
import { makeDecide } from "./decide.ts";
import { makeJudge } from "./judge.ts";
import { makeKeepAwake, makeNight, makeRunner, type NightDeps, type Runner } from "./night.ts";
import { PlatformError } from "./sprites.ts";

const recorded: RunnerEvent[] = readFileSync(new URL("../../fixtures/night.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map((line) => RunnerEventSchema.parse(JSON.parse(line)));

const rules = { apiPaths: ["src/api"], schemaPaths: ["migrations"], projectType: "hackathon" };
const limits = { maxTurns: 100, maxBudgetUsd: 5, maxHours: 8 };
const task = { task: "build an email queue", rules, limits };

const decide: Decide = async ({ tool }) => ({
  verdict: { kind: tool === "Bash" ? "deny" : "allow", reason: `decided on ${tool}` },
  summary: `Call ${tool}`,
  basis: "none",
  cardIds: [],
  needsOwner: false,
});

/** Fake neighbours of night: everything they see is written to steps. */
function stand(events: RunnerEvent[] = recorded, patch: Partial<NightDeps> = {}) {
  let clock = Date.parse("2026-12-26T22:00:00Z");
  const now = () => new Date(clock);
  const later = (ms: number) => void (clock += ms);
  const db = openDb(":memory:", now);
  const steps: string[] = [];
  const requests: RunRequest[] = [];
  let ids = 0;
  const state = (id: string) => {
    const d = db.getDecision(id);
    return `${d?.status} ${d?.verdict?.kind ?? "without a result"}`;
  };
  const runner: Runner = {
    run: async (request) => {
      requests.push(request);
      if (request.mode !== "resume") return void steps.push(request.mode);
      const answered = db.listDecisions(request.runId).find((d) => d.toolUseId === request.toolUseId);
      steps.push(`resume ${request.toolUseId} ${state(answered?.id ?? "")}`);
    },
    state: async () => ({ // the events file on work is intact
      status: "done", runId: "run-night-1", sessionId: "sess-night-1", lastSeq: db.getRun("run-night-1")?.lastSeq ?? 0,
    }),
    stop: async () => void steps.push("stop"),
    // like the real runner: after deferred it is silent until that call is answered
    events: async function* (after) {
      for (const event of events.filter((e) => e.seq > after)) {
        yield event;
        if (event.type !== "deferred") continue;
        const last = requests.at(-1);
        assert.equal(last?.mode === "resume" && last.toolUseId, event.toolUseId);
      }
    },
  };
  const sprites: Sprites = {
    checkpoint: async (sprite, id) => void steps.push(`checkpoint ${sprite} ${id} ${state(id)}`),
    fork: async () => {},
    destroy: async () => {},
  };
  const night = makeNight({
    db,
    sprites,
    sprite: "work",
    runner: () => runner,
    decide: (input) => {
      steps.push(`decide ${input.tool}`);
      return decide(input);
    },
    keepAwake: {
      hold: async (name, minutes) => void steps.push(`hold ${name} ${minutes}`),
      release: async (name) => void steps.push(`release ${name}`),
    },
    now,
    newId: () => (ids++ ? `d${ids - 1}` : "run-night-1"),
    pause: async () => {},
    ...patch,
  });
  return { db, night, steps, requests, later };
}

/** Advances the night clock together with the fake timers and lets the promises run. */
const elapser = (later: (ms: number) => void) => async (ms: number) => {
  later(ms);
  mock.timers.tick(ms);
  await new Promise(setImmediate);
};

test("AC-2: the recorded night passes without intervention, the order of steps is kept", async () => {
  const { db, night, steps } = stand();
  assert.equal(await night.start(task), "run-night-1");
  await night.settled();

  // d4 is taken by a held action between the third and fourth decisions
  const step = (n: number, id: string, tool: string, kind: string) => [
    `checkpoint work ${id} pending without a result`,
    `decide ${tool}`,
    `resume toolu_night_${n} decided ${kind}`,
  ];
  assert.deepEqual(steps, [
    "hold run-night-1 15",
    "start",
    ...step(1, "d1", "Bash", "deny"),
    ...step(2, "d2", "Write", "allow"),
    ...step(3, "d3", "AskUserQuestion", "allow"),
    "decide Bash", // held: only the description (ADR-0031), no checkpoint and no resume
    ...step(4, "d5", "Edit", "allow"),
    ...step(5, "d6", "Bash", "deny"),
    "release run-night-1",
  ]);
  const run = db.getRun("run-night-1");
  assert.equal(run?.status, "done");
  assert.equal(run?.sessionId, "sess-night-1");
  assert.equal(run?.lastSeq, 21);
  assert.equal(run?.costUsd.toFixed(2), "1.08");
});

test("all decisions of the night are recorded: taken, held and slipped", async () => {
  const { db, night, requests } = stand();
  await night.start(task);
  await night.settled();

  const decisions = db.listDecisions("run-night-1");
  assert.deepEqual(
    decisions.map((d) => [d.status, d.category, d.toolUseId, d.checkpointId]),
    [
      ["decided", "dependency", "toolu_night_1", "d1"],
      ["decided", "schema", "toolu_night_2", "d2"],
      ["decided", "question", "toolu_night_3", "d3"],
      ["held", "irreversible", null, null],
      ["decided", "service", "toolu_night_4", "d5"],
      ["decided", "delete", "toolu_night_5", "d6"],
      ["slipped", "other", null, null],
    ],
  );
  const [first] = decisions;
  assert.equal(first?.summary, "Call Bash");
  assert.equal(first?.basis, "none");
  assert.equal(first?.pauseMs, 0);
  assert.deepEqual(decisions[3]?.verdict, { kind: "hold", reason: "Held for the owner" });
  assert.deepEqual(decisions[6]?.input, { files: ["src/api/orders.js"] });
  assert.deepEqual(requests[1], {
    runId: "run-night-1",
    rules,
    limits: { maxTurns: 91, maxBudgetUsd: 4.79 },
    mode: "resume",
    sessionId: "sess-night-1",
    toolUseId: "toolu_night_1",
    verdict: { kind: "deny", reason: "decided on Bash" },
  });
});

async function collect(events: AsyncIterable<RunnerEvent>) {
  const seen: RunnerEvent[] = [];
  for await (const event of events) seen.push(event);
  return seen;
}

const short = (...types: string[]) => recorded.filter((e) => e.seq <= 3 || types.includes(e.type));

test("AC-24: the checkpoint was not created: the decision is taken, the reason is recorded", async () => {
  const { db, night } = stand(short("done"), {
    sprites: {
      checkpoint: async () => {
        throw new Error("503 storage_busy");
      },
      fork: async () => {},
      destroy: async () => {},
    },
  });
  await night.start(task);
  await night.settled();

  const [decision] = db.listDecisions("run-night-1");
  assert.equal(decision?.checkpointId, null);
  assert.equal(decision?.checkpointError, "503 storage_busy");
  assert.equal(decision?.status, "decided");
});

test("stopped from the runner stops the run with a reason", async () => {
  const stopped = RunnerEventSchema.parse({
    seq: 4, ts: "2026-12-26T23:00:00Z", runId: "run-night-1", type: "stopped",
    reason: "budget", costUsd: 4.79, turns: 90,
  });
  const { db, night } = stand([...short(), stopped]);
  await night.start(task);
  await night.settled();

  const run = db.getRun("run-night-1");
  assert.deepEqual([run?.status, run?.stopReason, run?.costUsd], ["stopped", "budget", 5]);
});

test("failure: the run is failed, the unanswered decision stays pending, keep-awake is released", async () => {
  const { db, night, steps, requests } = stand(recorded, {
    decide: async () => {
      throw new Error("decide crashed");
    },
  });
  await night.start(task);
  await night.settled();

  assert.equal(requests.length, 1, "a failure does not become permission: resume is not sent");
  assert.equal(db.listDecisions("run-night-1")[0]?.status, "pending");
  assert.deepEqual([db.getRun("run-night-1")?.status, db.getRun("run-night-1")?.stopReason], ["failed", "decide crashed"]);
  assert.equal(steps.at(-1), "release run-night-1");
});

test("the stream closed before done: the run is failed; foreign events are skipped", async () => {
  const foreign = recorded.map((e) => ({ ...e, runId: "run-old" }));
  const { db, night } = stand([...foreign.filter((e) => e.type !== "deferred"), ...recorded.slice(0, 2)]);
  await night.start(task);
  await night.settled();

  assert.equal(db.listDecisions("run-night-1").length, 0);
  assert.equal(db.getRun("run-night-1")?.lastSeq, 2);
  assert.equal(db.getRun("run-night-1")?.status, "failed");
});

test("keep-awake is extended every 10 minutes and is not extended after the end", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  const holds: number[] = [];
  let finish = () => {};
  const open = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const { night } = stand([], {
    keepAwake: { hold: async (_, minutes) => void holds.push(minutes), release: async () => {} },
    runner: () => ({
      run: async () => {},
      state: async () => assert.fail("there was no connection loss"),
      stop: async () => assert.fail("time is not up"),
      events: async function* () {
        await open;
        yield* recorded.filter((e) => e.type === "done");
      },
    }),
  });
  await night.start(task);
  mock.timers.tick(10 * 60_000 - 1);
  assert.deepEqual(holds, [15]);
  mock.timers.tick(1);
  mock.timers.tick(10 * 60_000);
  assert.deepEqual(holds, [15, 15, 15]);
  finish();
  await night.settled();
  mock.timers.tick(30 * 60_000);
  assert.equal(holds.length, 3);
  mock.timers.reset();
});

test("keep-awake by default is the sprite-env commands", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sprite-env-"));
  const log = join(dir, "log");
  writeFileSync(join(dir, "sprite-env"), `#!/bin/sh\necho "$@" >> "${log}"\n`);
  chmodSync(join(dir, "sprite-env"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${dir}${delimiter}${path}`;
  try {
    const keepAwake = makeKeepAwake();
    await keepAwake.hold("run-1", 15);
    await keepAwake.release("run-1");
    assert.equal(readFileSync(log, "utf8"), "keep-awake --for 15m\nkeep-awake --release\n");
  } finally {
    process.env.PATH = path;
    rmSync(dir, { recursive: true });
  }
});

test("keep-awake: a started extension ends before the release, a failure does not break the queue", async () => {
  const calls: string[] = [];
  let fail: (error: Error) => void = () => {};
  const keepAwake = makeKeepAwake((args) => {
    calls.push(args.join(" "));
    if (calls.length > 1) return Promise.resolve();
    return new Promise((_, reject) => {
      fail = reject;
    });
  });
  const hold = assert.rejects(keepAwake.hold("run-1", 15), /no connection/);
  const release = keepAwake.release("run-1");
  await new Promise(setImmediate);
  assert.deepEqual(calls, ["keep-awake --for 15m"]);
  fail(new Error("no connection"));
  await Promise.all([hold, release]);
  assert.deepEqual(calls, ["keep-awake --for 15m", "keep-awake --release"]);
});

test("keep-awake: one lease per machine, released after the last night", async () => {
  const calls: string[] = [];
  const keepAwake = makeKeepAwake(async (args) => void calls.push(args.join(" ")));
  await keepAwake.hold("run-1", 15);
  await keepAwake.hold("run-2", 15);
  await keepAwake.release("run-1");
  assert.deepEqual(calls, ["keep-awake --for 15m", "keep-awake --for 15m"]);
  await keepAwake.release("run-2");
  assert.equal(calls.at(-1), "keep-awake --release");
});

test("runner client: address, POST /run and the /events stream with empty lines and breaks mid-line", async () => {
  const [first, second] = recorded;
  const body = `${JSON.stringify(first)}\n\n${JSON.stringify(second)}\n`;
  const bytes = new TextEncoder().encode(body);
  const calls: [string, string | undefined][] = [];
  const fetcher: typeof fetch = async (url, init) => {
    calls.push([String(url), init?.body as string | undefined]);
    if (init?.method === "POST") return new Response(null, { status: calls.length > 2 ? 409 : 202 });
    return new Response(new ReadableStream({
      start: (stream) => {
        // 7 bytes at a time: lines are cut in the middle
        for (let i = 0; i < bytes.length; i += 7) stream.enqueue(bytes.slice(i, i + 7));
        stream.close();
      },
    }));
  };
  const runner = makeRunner("work", fetcher);
  const request: RunRequest = {
    runId: "r1", rules, limits: { maxTurns: 1, maxBudgetUsd: 1 }, mode: "start", prompt: "task",
  };

  await runner.run(request);
  assert.deepEqual(await collect(runner.events(5)), [first, second]);
  await assert.rejects(runner.run(request), /409/);
  assert.deepEqual(calls.slice(0, 2), [
    ["http://runner--work.sprite.internal/run", JSON.stringify(request)],
    ["http://runner--work.sprite.internal/events?after=5", undefined],
  ]);
});

/** Runner client against a real local server: the sockets are live, the end of the test cuts them. */
async function serve(t: TestContext, server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => void server.close().closeAllConnections());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return makeRunner("work", (url, init) => fetch(base + new URL(String(url)).pathname, init));
}

test("GET /events: empty lines keep the connection, silence breaks it", async (t) => {
  const [first] = recorded;
  let stream: ServerResponse | undefined;
  const server = createServer((_, res) => {
    stream = res;
    res.write(`${JSON.stringify(first)}\n`);
  });
  const runner = await serve(t, server);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events = runner.events(0)[Symbol.asyncIterator]();
  assert.deepEqual((await events.next()).value, first);

  // while the consumer is busy with an event, silence does not count
  t.mock.timers.tick(10 * 60_000);
  let broken = false;
  const next = events.next().catch((error: unknown) => {
    broken = true;
    throw error;
  });
  const rejected = assert.rejects(next, /went silent/);
  for (let beat = 0; beat < 8; beat++) {
    t.mock.timers.tick(15_000);
    stream?.write("\n");
    // real socket: let the line arrive
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(broken, false);
  t.mock.timers.tick(60_000);
  await rejected;
});

test("POST /run, POST /stop and GET /state: with no answer or an unfinished body they are cut after 30 s", async (t) => {
  let heard = () => {};
  let half = false; // headers and the start of the body are there, the end is not
  const server = createServer((_, res) => {
    if (half) res.writeHead(200).write("{");
    heard();
  });
  const runner = await serve(t, server);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const request: RunRequest = {
    runId: "r1", rules, limits: { maxTurns: 1, maxBudgetUsd: 1 }, mode: "start", prompt: "task",
  };
  const cases: [() => Promise<unknown>, boolean, RegExp][] = [
    [() => runner.run(request), false, /POST \/run did not respond/],
    [() => runner.stop(), false, /POST \/stop did not respond/],
    [() => runner.state(), false, /GET \/state did not respond/],
    [() => runner.state(), true, /GET \/state did not respond/],
  ];
  for (const [call, partial, expected] of cases) {
    half = partial;
    const arrived = new Promise<void>((resolve) => (heard = resolve));
    let broken = false;
    const rejected = assert.rejects(call().catch((error: unknown) => {
      broken = true;
      throw error;
    }), expected);
    await arrived;
    // real socket: let the headers arrive, and then the failure handler, if the request is already cut
    const settle = async () => {
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    };
    await settle();
    t.mock.timers.tick(29_999);
    await settle();
    assert.equal(broken, false);
    t.mock.timers.tick(1);
    await rejected;
  }
});

type Segment = { events?: RunnerEvent[]; broken?: boolean; silent?: boolean | Promise<void> };

/**
 * Fake runner with a script: each connection to /events gives the next segment and breaks
 * (broken: with an error, silent: stays open and silent, otherwise by closing); /state gives the next state,
 * the last one repeats.
 */
function flaky(
  segments: Segment[],
  states: (Partial<RunnerState> | Error)[] = [{}],
  fail: (request: RunRequest, call: number) => boolean = () => false,
  patch: Partial<NightDeps> = {},
) {
  const sent: RunRequest[] = [];
  const afters: number[] = [];
  const delays: number[] = [];
  const stood = stand([], {
    pause: async (ms) => void delays.push(ms),
    runner: () => ({
      run: async (request) => {
        sent.push(request);
        if (fail(request, sent.length)) throw new Error("runner: POST /run answered 409");
      },
      state: async () => {
        const next = states.length > 1 ? states.shift() : states[0];
        if (next instanceof Error) throw next;
        const lastSeq = stood.db.getRun("run-night-1")?.lastSeq ?? 0; // the events file on work is intact
        return { status: "running", runId: "run-night-1", sessionId: "sess-night-1", lastSeq, ...next };
      },
      stop: async () => void stood.steps.push("stop"),
      events: async function* (after) {
        // with a non-empty last_seq it is read from the start only for turns: serve what is already processed
        const lastSeq = stood.db.getRun("run-night-1")?.lastSeq ?? 0;
        if (after === 0 && lastSeq) return yield* recorded.filter((e) => e.seq <= lastSeq);
        afters.push(after);
        const segment = segments.shift() ?? {};
        yield* segment.events ?? [];
        if (segment.silent) await (segment.silent === true ? new Promise(() => {}) : segment.silent);
        if (segment.broken) throw new Error("connection broken");
      },
    }),
    ...patch,
  });
  const resumes = () => sent.flatMap((r) => (r.mode === "resume" ? [r.toolUseId] : []));
  const result = () => {
    const run = stood.db.getRun("run-night-1");
    return [run?.status, run?.stopReason];
  };
  return { ...stood, sent, afters, delays, resumes, result };
}

const seq = (...numbers: number[]) => recorded.filter((e) => numbers.includes(e.seq));
const done = seq(21);

test("AC-21: connection loss and repeated events: reconnect from the last number, nothing twice", async () => {
  const { db, night, afters, delays, resumes, result, steps } = flaky([
    { events: seq(1, 2), broken: true },
    { events: seq(2, 3) },
    { events: [...seq(1, 3, 4), ...done], broken: true },
  ]);
  await night.start(task);
  await night.settled();

  assert.deepEqual(afters, [0, 2, 3]);
  assert.deepEqual(delays, [1000, 1000]);
  assert.equal(db.listDecisions("run-night-1").length, 1);
  assert.equal(steps.filter((s) => s.startsWith("decide")).length, 1);
  assert.deepEqual(resumes(), ["toolu_night_1"]);
  assert.deepEqual(result(), ["done", null]);
});

test("AC-21: the runner is unreachable: pauses grow, then failed", async () => {
  const { night, delays, result } = flaky([], [new Error("no connection")]);
  await night.start(task);
  await night.settled();

  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  assert.deepEqual(result(), ["failed", "the event stream closed before the night ended"]);
});

test("AC-23: work restarted: the session is continued once with the answer to the last call", async () => {
  const { night, sent, resumes, result } = flaky(
    [{ events: seq(1, 3), broken: true }, { events: done }],
    [{ status: "idle", runId: null }],
  );
  await night.start(task);
  await night.settled();

  assert.deepEqual(resumes(), ["toolu_night_1", "toolu_night_1"]);
  assert.deepEqual(sent[2], sent[1]);
  assert.deepEqual(result(), ["done", null]);
});

test("AC-23: work crashed again: the run is failed", async () => {
  const { night, resumes, result } = flaky([{ events: seq(1, 3), broken: true }], [{ status: "error" }]);
  await night.start(task);
  await night.settled();

  assert.equal(resumes().length, 2);
  assert.deepEqual(result(), ["failed", "work restarted again"]);
});

/** work restarted between segments; marks: the continuation flag in the database at each POST /run. */
async function restarted(segments: Segment[]) {
  const marks: (boolean | undefined)[] = [];
  const stood = flaky(segments, [{ status: "idle", runId: null }], () => {
    marks.push(stood.db.getRun("run-night-1")?.continued);
    return false;
  });
  await stood.night.start(task);
  await stood.night.settled();
  return { ...stood, marks };
}

test("AC-23: the continuation flag is in the database by the time of POST /run", async () => {
  const { marks } = await restarted([{ events: seq(1, 3), broken: true }, { events: done }]);

  assert.deepEqual(marks, [false, false, true]);
});

test("AC-23: work crashed after started before the first pause: one continue with the rest of the limits, the night goes on", async () => {
  const { marks, sent, result } = await restarted([{ events: seq(1), broken: true }, { events: [...seq(2, 3), ...done] }]);

  assert.deepEqual(sent.map((r) => r.mode), ["start", "continue", "resume"]);
  assert.deepEqual(sent[1], {
    runId: "run-night-1", rules, limits: { maxTurns: 100, maxBudgetUsd: 5 }, mode: "continue", sessionId: "sess-night-1",
  });
  assert.deepEqual(marks, [false, true, true]);
  assert.deepEqual(result(), ["done", null]);
});

test("AC-23: after continue work crashed again: the run is failed, there is no second continue", async () => {
  const { night, sent, result } = flaky([{ events: seq(1), broken: true }], [{ status: "idle" }]);
  await night.start(task);
  await night.settled();

  assert.deepEqual(sent.map((r) => r.mode), ["start", "continue"]);
  assert.deepEqual(result(), ["failed", "work restarted again"]);
});

test("an error event without a connection loss: the turn is lost, so continue; it runs by itself, so leave it", async () => {
  const run = async (status: "error" | "running") => {
    const stood = flaky([{ events: [...seq(1, 3, 19), ...done] }], [{ status }]);
    await stood.night.start(task);
    await stood.night.settled();
    return stood.resumes().length;
  };
  assert.equal(await run("error"), 2);
  assert.equal(await run("running"), 1);
});

test("AC-23: error before started repeats: one more start, then failed", async () => {
  const errors = [1, 2, 3].map((n) => RunnerEventSchema.parse({
    seq: n, ts: "2026-12-26T23:00:00Z", runId: "run-night-1", type: "error", message: "the SDK did not start",
  }));
  const { night, sent, result } = flaky([{ events: errors }], [{ status: "error", sessionId: null }]);
  await night.start(task);
  await night.settled();

  assert.deepEqual(sent.map((r) => r.mode), ["start", "start"]);
  assert.deepEqual(result(), ["failed", "work restarted again"]);
});

test("AC-21: after error /state did not answer and the stream is open: reconnect and reconcile", async () => {
  const { night, afters, resumes, result } = flaky(
    [{ events: seq(1, 3, 19), silent: true }, { events: done }],
    [new Error("no connection"), { status: "error" }],
  );
  await night.start(task);
  await night.settled();

  assert.deepEqual(afters, [0, 19]);
  assert.equal(resumes().length, 2);
  assert.deepEqual(result(), ["done", null]);
});

test("resume did not arrive: send it again; on 409 look at /state", async () => {
  const lost = flaky([{ events: [...seq(1, 3), ...done] }], [{ status: "deferred" }], (_, call) => call === 2);
  await lost.night.start(task);
  await lost.night.settled();
  assert.deepEqual(lost.resumes(), ["toolu_night_1", "toolu_night_1"]);
  assert.deepEqual(lost.result(), ["done", null]);
  assert.equal(lost.db.getRun("run-night-1")?.continued, false);

  const taken = flaky([{ events: [...seq(1, 3), ...done] }], [{ status: "running" }], (_, call) => call === 2);
  await taken.night.start(task);
  await taken.night.settled();
  assert.deepEqual(taken.resumes(), ["toolu_night_1"]);
  assert.deepEqual(taken.result(), ["done", null]);
});

test("resume is never accepted: the run is failed", async () => {
  const { night, resumes, result } = flaky(
    [{ events: seq(1, 3) }], [{ status: "deferred" }], (request) => request.mode === "resume",
  );
  await night.start(task);
  await night.settled();

  assert.equal(resumes().length, 8);
  assert.deepEqual(result(), ["failed", "runner: POST /run answered 409"]);
});

/** The database as a crashed deputy left it: the run is going, decision d1 is recorded before seq 3. */
function crashed(stood: Pick<ReturnType<typeof flaky>, "db">, result?: Parameters<NightDeps["db"]["recordResult"]>[1]) {
  const { db } = stood;
  db.createRun({ id: "run-night-1", sprite: "work", task: task.task, rules, limits });
  db.handleEvent("run-night-1", 3, () => {
    db.updateRun("run-night-1", { sessionId: "sess-night-1" });
    db.createDecision({
      id: "d1", runId: "run-night-1", toolUseId: "toolu_night_1", category: "dependency", tool: "Bash", input: {},
    });
  });
  if (result) db.recordResult("d1", result);
}

/** Crashed after writing the result: the database does not show whether resume arrived. */
async function recoverDecided(stood: ReturnType<typeof flaky>) {
  crashed(stood, { verdict: { kind: "allow", reason: "yes" } });
  stood.db.setDecisionStatus("d1", "decided");
  await stood.night.recover();
  await stood.night.settled();
}

test("AC-22: after a restart a pending decision is decided again and the night goes on", async () => {
  const stood = flaky([{ events: done }]);
  crashed(stood);
  await stood.night.recover();
  await stood.night.settled();

  assert.deepEqual(stood.steps, [
    "hold run-night-1 15", "checkpoint work d1 pending without a result", "decide Bash", "release run-night-1",
  ]);
  assert.deepEqual(stood.resumes(), ["toolu_night_1"]);
  assert.deepEqual(stood.afters, [3]);
  assert.equal(stood.db.getDecision("d1")?.status, "decided");
  assert.deepEqual(stood.result(), ["done", null]);
});

test("AC-22: a recorded checkpoint and result are not repeated, resume is sent", async () => {
  const stood = flaky([{ events: done }]);
  crashed(stood, { checkpointId: "d1", verdict: { kind: "deny", reason: "recorded" } });
  await stood.night.recover();
  await stood.night.settled();

  assert.deepEqual(stood.steps, ["hold run-night-1 15", "release run-night-1"]);
  assert.deepEqual(stood.sent.map((r) => r.mode === "resume" && r.verdict.reason), ["recorded"]);
});

test("AC-22: the result exists but resume did not arrive: the runner waits, send it again", async () => {
  const stood = flaky([{ events: done }], [{ status: "deferred", lastSeq: 3 }]);
  await recoverDecided(stood);

  assert.deepEqual(stood.resumes(), ["toolu_night_1"]);
  assert.deepEqual(stood.result(), ["done", null]);
  assert.equal(stood.db.getRun("run-night-1")?.continued, false); // an answer to deferred is not a continuation
});

test("AC-22: resume arrived: after a restart only read the rest; the runner is silent, so wait for it", async () => {
  const stood = flaky([{ events: done }], [new Error("work is waking up"), { lastSeq: 9 }]);
  await recoverDecided(stood);

  assert.deepEqual(stood.sent, []);
  assert.deepEqual(stood.afters, [3]);
  assert.deepEqual(stood.result(), ["done", null]);
});

test("AC-22: deputy crashed before POST /run: the run is sent again; finished ones are left alone", async () => {
  const stood = flaky([{ events: [...seq(1), ...done] }], [{ status: "idle", runId: null }]);
  stood.db.createRun({ id: "run-old", sprite: "work", task: "old", rules, limits });
  stood.db.updateRun("run-old", { status: "done" });
  stood.db.createRun({ id: "run-night-1", sprite: "work", task: task.task, rules, limits });
  await stood.night.recover();
  await stood.night.settled();

  assert.deepEqual(stood.sent.map((r) => [r.mode, r.runId]), [["start", "run-night-1"]]);
  assert.deepEqual(stood.result(), ["done", null]);
});

test("AC-23: a deputy restart does not give a second continuation", async () => {
  let release = () => {};
  const silent = new Promise<void>((resolve) => void (release = resolve));
  const stood = flaky([{ events: seq(1, 3), broken: true }, { silent }], [{ status: "idle", runId: null }]);
  await stood.night.start(task);
  while (stood.afters.length < 2) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stood.resumes().length, 2);

  // the previous deputy is abandoned on a silent stream, a new one opens the same database
  const sent: RunRequest[] = [];
  const restarted = stand([], {
    db: stood.db,
    runner: () => ({
      run: async (request) => void sent.push(request),
      state: async () => ({ status: "idle", runId: null, sessionId: null, lastSeq: 3 }), // the events file is intact
      events: async function* (after) {
        if (after === 0) yield* seq(1, 3); // recounting turns after a restart
      },
      stop: async () => assert.fail("time is not up"),
    }),
  });
  await restarted.night.recover();
  await restarted.night.settled();

  assert.deepEqual(sent, []);
  assert.deepEqual(stood.result(), ["failed", "work restarted again"]);
  release(); // otherwise the keep-awake timer of the abandoned night keeps the tests from exiting
  await stood.night.settled();
});

test("AC-22: a deputy restart and an answer to deferred do not set the flag", async () => {
  const stood = flaky([{ events: done }]);
  crashed(stood);
  await stood.night.recover();
  await stood.night.settled();

  assert.deepEqual(stood.resumes(), ["toolu_night_1"]);
  assert.equal(stood.db.getRun("run-night-1")?.continued, false);
});

test("AC-25: the model is silent: resume carries hold with basis error", async () => {
  const stood = flaky([{ events: [...seq(1, 3), ...done] }], [{}], () => false, {
    decide: makeDecide({ cards: () => [], judge: async () => null, now: () => new Date("2026-12-26T22:00:00Z") }),
  });
  await stood.night.start(task);
  await stood.night.settled();

  assert.equal(stood.sent[1]?.mode === "resume" && stood.sent[1].verdict.kind, "hold");
  assert.equal(stood.db.listDecisions("run-night-1")[0]?.basis, "error");
});

test("runner client: POST /stop", async () => {
  const calls: string[] = [];
  const runner = makeRunner("work", async (url, init) => {
    calls.push(`${init?.method} ${url}`);
    return new Response(null, { status: calls.length > 1 ? 409 : 202 });
  });
  await runner.stop();
  await assert.rejects(runner.stop(), /409/);
  assert.equal(calls[0], "POST http://runner--work.sprite.internal/stop");
});

test("runner client: GET /state", async () => {
  const state: RunnerState = { status: "deferred", runId: "r1", sessionId: "s", lastSeq: 3 };
  const urls: string[] = [];
  const runner = makeRunner("work", async (url) => {
    urls.push(String(url));
    return urls.length > 1 ? new Response(null, { status: 500 }) : Response.json(state);
  });
  assert.deepEqual(await runner.state(), state);
  await assert.rejects(runner.state(), /500/);
  assert.equal(urls[0], "http://runner--work.sprite.internal/state");
});

const spentAt = (stood: { requests: RunRequest[] }) => stood.requests.map((r) => r.limits);

/** Two segments with cost and done: what went to the runner and how the night ended. */
async function nightWith(over: Partial<typeof limits>) {
  const stood = stand([...seq(1, 3, 4, 5), ...done]);
  await stood.night.start({ ...task, limits: { ...limits, ...over } });
  await stood.night.settled();
  const run = stood.db.getRun("run-night-1");
  return { ...stood, end: [run?.status, run?.stopReason] };
}

const deferred = recorded.filter((e) => e.type === "deferred");
const [spentFirst] = deferred;
assert.ok(spentFirst);

test("AC-26: each segment gets the remaining turns and budget", async () => {
  const stood = stand();
  await stood.night.start(task);
  await stood.night.settled();

  let turns = limits.maxTurns;
  let budget = limits.maxBudgetUsd;
  const expected = [{ maxTurns: turns, maxBudgetUsd: budget }];
  for (const e of deferred) {
    turns -= e.turns;
    budget = Math.round((budget - e.costUsd) * 1e6) / 1e6;
    expected.push({ maxTurns: turns, maxBudgetUsd: budget });
  }
  assert.deepEqual(spentAt(stood), expected);
});

test("AC-26: turns ran out: the segment does not start, stopped with reason turns", async () => {
  const { end, requests, db } = await nightWith({ maxTurns: spentFirst.turns });
  assert.deepEqual(requests.map((r) => r.mode), ["start"]);
  assert.deepEqual(end, ["stopped", "turns"]);
  assert.equal(db.listDecisions("run-night-1")[0]?.status, "decided");
});

test("AC-26: the budget ran out: the segment does not start, stopped with reason budget", async () => {
  const { end, requests } = await nightWith({ maxBudgetUsd: spentFirst.costUsd });
  assert.deepEqual(requests.map((r) => r.mode), ["start"]);
  assert.deepEqual(end, ["stopped", "budget"]);
});

test("AC-26: time ran out between segments: resume is not sent, reason time", async () => {
  const stood = stand(recorded, {
    decide: (input) => {
      stood.later(limits.maxHours * 3_600_000);
      return decide(input);
    },
  });
  await stood.night.start(task);
  await stood.night.settled();

  assert.deepEqual(stood.requests.map((r) => r.mode), ["start"]);
  const run = stood.db.getRun("run-night-1");
  assert.deepEqual([run?.status, run?.stopReason], ["stopped", "time"]);
});

test("AC-26: time ran out mid-turn: POST /stop, reason time; a foreign turn is left alone", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const hours = limits.maxHours * 3_600_000;
  let stops = 0;
  let owner = "run-other";
  let finish = () => {};
  const stopped = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const stood = stand([], {
    runner: () => ({
      run: async () => {},
      state: async () => ({ status: "running", runId: owner, sessionId: null, lastSeq: 0 }),
      stop: async () => {
        stops++;
        finish();
      },
      events: async function* () {
        await stopped;
        yield RunnerEventSchema.parse({
          seq: 1, ts: "2026-12-27T06:00:00Z", runId: "run-night-1", type: "stopped",
          reason: "request", costUsd: 1, turns: 7,
        });
      },
    }),
  });
  await stood.night.start(task);
  const elapse = elapser(stood.later);
  await elapse(hours - 1);
  await elapse(1);
  assert.equal(stops, 0);
  owner = "run-night-1";
  await elapse(30_000);
  assert.equal(stops, 1);
  await stood.night.settled();
  await elapse(hours);
  assert.equal(stops, 1);
  const run = stood.db.getRun("run-night-1");
  assert.deepEqual([run?.status, run?.stopReason, run?.costUsd], ["stopped", "time", 1]);
  mock.timers.reset();
});

// the first /state after an accepted request does not answer: the interrupt is retried
for (const lost of [0, 1]) {
  test(`time ran out while resume was on the way and it was accepted: own turn is interrupted (/state failures: ${lost})`, async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    let accepted = false;
    let failures = lost;
    let stops = 0;
    let accept = () => {};
    const inFlight = new Promise<void>((resolve) => {
      accept = resolve;
    });
    const stood = stand([], {
      runner: () => ({
        run: async (request) => {
          if (request.mode !== "resume") return;
          await inFlight;
          accepted = true;
        },
        state: async () => {
          if (accepted && failures-- > 0) throw new Error("connection lost");
          return {
            status: accepted ? "running" : "deferred", runId: "run-night-1", sessionId: "sess-night-1",
            lastSeq: stood.db.getRun("run-night-1")?.lastSeq ?? 0,
          };
        },
        stop: async () => void stops++,
        events: async function* (after, signal) {
          signal?.throwIfAborted();
          yield* recorded.filter((e) => e.seq > after && e.seq <= 3);
        },
      }),
    });
    await stood.night.start(task);
    const elapse = elapser(stood.later);
    await elapse(0);
    await elapse(limits.maxHours * 3_600_000);
    await elapse(30_000);
    assert.equal(stops, 0);
    accept();
    await stood.night.settled();

    assert.equal(stops, 1);
    const run = stood.db.getRun("run-night-1");
    assert.deepEqual([run?.status, run?.stopReason], ["stopped", "time"]);
    mock.timers.reset();
  });
}

test("AC-26: after a restart the remainder is counted from the database and the runner events", async () => {
  const stood = flaky([{ events: done }]);
  crashed(stood);
  stood.db.updateRun("run-night-1", { costUsd: spentFirst.costUsd });
  await stood.night.recover();
  await stood.night.settled();

  assert.deepEqual(spentAt({ requests: stood.sent }), [{
    maxTurns: limits.maxTurns - spentFirst.turns,
    maxBudgetUsd: Math.round((limits.maxBudgetUsd - spentFirst.costUsd) * 1e6) / 1e6,
  }]);
});

test("AC-26: events for counting turns cannot be read: the segment does not start, the run is failed", async () => {
  const stood = flaky([], [{}], () => false, {
    runner: () => ({
      run: async () => assert.fail("remainder unknown"),
      state: async () => ({ status: "deferred", runId: "run-night-1", sessionId: "sess-night-1", lastSeq: 3 }),
      stop: async () => {},
      events: async function* () {},
    }),
  });
  await recoverDecided(stood);
  assert.equal(stood.result()[0], "failed");
});

for (const status of ["running", "idle"] as const) {
  test(`the events file on work is rolled back (${status}): the stream is not read, the run is failed, own turn is interrupted`, async () => {
    const stood = flaky([{ silent: true }], [{ status, lastSeq: 2 }]);
    await recoverDecided(stood);

    assert.deepEqual(stood.sent, []);
    assert.deepEqual(stood.afters, []);
    assert.equal(stood.steps.includes("stop"), status === "running");
    assert.deepEqual(stood.result(), ["failed", "work lost events: the runner's last is 2, already read 3"]);
  });
}

test("the events file is gone before resume: turns are not counted from an empty stream, the run is failed", async () => {
  const stood = flaky([{ silent: true }], [{ status: "idle", runId: null, lastSeq: 0 }]);
  crashed(stood);
  await stood.night.recover();
  await stood.night.settled();

  assert.deepEqual(stood.sent, []);
  assert.deepEqual(stood.result(), ["failed", "work lost events: the runner's last is 0, already read 3"]);
});

// empty last_seq: the read after it hangs, non-empty with a pending decision: the turn counting
for (const counting of [false, true]) {
  test(`time is up, there is no turn and the stream is silent${counting ? " (turn counting)" : ""}: stopped on time`, async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const stood = stand([], {
      runner: () => ({
        run: async () => assert.fail("time is up"),
        state: async () => ({ status: "deferred", runId: "run-night-1", sessionId: "sess-night-1", lastSeq: 3 }),
        stop: async () => assert.fail("there is no turn"),
        // an open connection without events: ends only on signal
        events: async function* (_after, signal) {
          await new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));
          yield* [];
        },
      }),
    });
    const { db } = stood;
    if (counting) crashed(stood);
    else db.createRun({ id: "run-night-1", sprite: "work", task: task.task, rules, limits });
    await stood.night.recover();
    const elapse = elapser(stood.later);
    await elapse(0); // recover has only started the night: let it set the timers
    await elapse(limits.maxHours * 3_600_000);
    assert.equal(db.getRun("run-night-1")?.status, "running");
    await elapse(30_000);
    await stood.night.settled();

    const run = db.getRun("run-night-1");
    assert.deepEqual([run?.status, run?.stopReason], ["stopped", "time"]);
    mock.timers.reset();
  });
}

test("runner client: signal cuts an open GET /events", async () => {
  const expired = new AbortController();
  const runner = makeRunner("work", async (_url, init) => new Response(new ReadableStream({
    start: (stream) => init?.signal?.addEventListener("abort", () => stream.error(init.signal?.reason)),
  })));
  const reading = assert.rejects(async () => {
    for await (const event of runner.events(0, expired.signal)) assert.fail(event.type);
  }, /enough/);
  await new Promise(setImmediate);
  expired.abort(new Error("enough"));
  await reading;
});

/** A finished night with one decision and fake Sprites; the fork's runner remembers the source night's events. */
async function redoStand(
  options: { decide?: Decide; events?: RunnerEvent[]; sprites?: Partial<Sprites>; appUrl?: NightDeps["appUrl"]; pause?: NightDeps["pause"] } = {},
) {
  const night1 = options.events ?? [...seq(1, 3), ...done];
  const forkLog: RunnerEvent[] = night1.filter((e) => e.seq <= 3);
  const platform: string[] = [];
  const sent: [string, RunRequest][] = [];
  const afters: number[] = [];
  let judged = 0;
  const own = (request: RunRequest): RunnerEvent =>
    ({ ...done[0]!, seq: 4, runId: request.runId, ts: "2026-12-27T07:00:00Z" });
  const stood: ReturnType<typeof stand> = stand([], {
    ...(options.appUrl && { appUrl: options.appUrl }),
    ...(options.pause && { pause: options.pause }),
    decide: async (input) => {
      judged++;
      return (options.decide ?? decide)(input);
    },
    sprites: {
      checkpoint: async () => {},
      fork: async (sprite, checkpointId, name) => void platform.push(`fork ${sprite} ${checkpointId} ${name}`),
      destroy: async (sprite) => void platform.push(`destroy ${sprite}`),
      ...options.sprites,
    },
    runner: (sprite) => ({
      run: async (request) => {
        sent.push([sprite, request]);
        if (sprite !== "work") forkLog.push(own(request));
      },
      state: async () => {
        const last = (sprite === "work" ? night1 : forkLog).at(-1)!;
        return { status: "deferred", runId: last.runId, sessionId: "sess-night-1", lastSeq: last.seq };
      },
      stop: async () => assert.fail("time is not up"),
      events: async function* (after) {
        if (sprite !== "work") afters.push(after);
        yield* (sprite === "work" ? night1 : forkLog).filter((e) => e.seq > after);
      },
    }),
  });
  await stood.night.start(task);
  await stood.night.settled();
  const redo = async (args: Partial<Parameters<typeof stood.night.redo>[0]> = {}) => {
    const runId = await stood.night.redo({ decisionId: "d1", reason: "We do not take Redis", replaceFork: false, ...args });
    await stood.night.settled();
    return runId;
  };
  const onFork = () => sent.filter(([sprite]) => sprite !== "work");
  return { ...stood, redo, platform, sent, onFork, afters, judged: () => judged };
}

const allow: Decide = async (input) => ({ ...(await decide(input)), verdict: { kind: "allow", reason: "yes" } });

test("AC-7: redo: a fork from the checkpoint, the same session with the owner's answer, a new linked run", async () => {
  const { db, redo, platform, onFork, afters, judged } = await redoStand({ decide: allow });
  const before = db.getRun("run-night-1");
  const runId = await redo();

  assert.deepEqual(platform, [`fork work d1 redo-${runId}`]);
  assert.equal(judged(), 1, "the owner's answer goes without decide");
  const reason = "We do not take Redis\nPick another way yourself and continue the task";
  assert.deepEqual(onFork(), [[`redo-${runId}`, {
    runId, rules, limits: { maxTurns: 100, maxBudgetUsd: 5 },
    mode: "resume", sessionId: "sess-night-1", toolUseId: "toolu_night_1", verdict: { kind: "deny", reason },
  }]]);
  assert.deepEqual(afters, [3]);
  const run = db.getRun(runId);
  assert.deepEqual(
    [run?.parentRunId, run?.redoDecisionId, run?.sprite, run?.status, run?.lastSeq],
    ["run-night-1", "d1", `redo-${runId}`, "done", 4],
  );
  assert.deepEqual(db.getRun("run-night-1"), before, "the source night is untouched");
  assert.deepEqual([db.getDecision("d1")?.ownerVerdict, db.getDecision("d1")?.ownerReason], ["redo", "We do not take Redis"]);
  assert.equal(db.listDecisions(runId)[0]?.verdict?.reason, "We do not take Redis", "the instruction for Claude does not go to the page");
  const [card] = db.activeCards();
  assert.deepEqual(
    [card?.source, card?.why, card?.chosen, card?.rejected, card?.projectType],
    [`redo:d1:${runId}`, "We do not take Redis", null, ["do it"], "hackathon"],
  );
});

test("A-63: start and redo each write app_url for their own Sprite; without appUrl the field is empty", async () => {
  const { db, redo } = await redoStand({ appUrl: (sprite) => `https://${sprite}-abc12.sprites.app` });
  const runId = await redo();
  assert.equal(db.getRun("run-night-1")?.appUrl, "https://work-abc12.sprites.app");
  assert.equal(db.getRun(runId)?.appUrl, `https://redo-${runId}-abc12.sprites.app`);

  const bare = await redoStand();
  const bareId = await bare.redo();
  assert.deepEqual([bare.db.getRun("run-night-1")?.appUrl, bare.db.getRun(bareId)?.appUrl], [null, null]);
});

test("AC-7: a denied thing is redone into an allowed one, the reason is only the owner's words", async () => {
  const { db, redo, onFork } = await redoStand();
  await redo({ reason: "Redis is fine" });

  const [, request] = onFork()[0]!;
  assert.deepEqual(request.mode === "resume" && request.verdict, { kind: "allow", reason: "Redis is fine" });
  assert.equal(db.activeCards()[0]?.chosen, "do it");
});

const question = "Where to store the queue?";

/** A night where the decision is an answer to a question: Redis is chosen. */
function questionStand() {
  const events = [...seq(1), RunnerEventSchema.parse({
    ...recorded[2]!, tool: "AskUserQuestion", category: "question",
    input: { questions: [{ question, options: [{ label: "Redis (Recommended)" }, { label: "Postgres" }] }] },
  }), ...done];
  events.splice(1, 0, ...seq(2));
  return redoStand({
    events,
    decide: async (input) => ({
      ...(await decide(input)),
      verdict: { kind: "answer", reason: "recommendation", answers: { [question]: "Redis (Recommended)" } },
    }),
  });
}

test("AC-7: a question is redone with the chosen option; without it the redo is refused before the fork", async () => {
  const { db, redo, onFork, platform } = await questionStand();

  await assert.rejects(redo(), /pick a new answer/);
  await assert.rejects(redo({ answers: { "something else?": "Postgres" } }), /pick a new answer/);
  for (const empty of ["", "  ", [], ["Postgres", " "]]) {
    await assert.rejects(redo({ answers: { [question]: empty } }), /pick a new answer/);
  }
  assert.deepEqual(platform, []);
  await redo({ answers: { [question]: "Postgres" } });

  const [, request] = onFork()[0]!;
  assert.deepEqual(request.mode === "resume" && request.verdict, {
    kind: "answer", reason: "We do not take Redis", answers: { [question]: "Postgres" },
  });
  const [card] = db.activeCards();
  assert.deepEqual(
    [card?.question, card?.chosen, card?.rejected, card?.recommended],
    [question, "Postgres", ["Redis (Recommended)"], "Redis (Recommended)"],
  );
});

test("AC-7: no checkpoint: refusal with a reason, the fork is not created", async () => {
  const { redo, platform } = await redoStand({
    sprites: {
      checkpoint: async () => {
        throw new Error("503 storage_busy");
      },
    },
  });
  await assert.rejects(redo(), /no checkpoint: 503 storage_busy/);
  await assert.rejects(redo({ decisionId: "no" }), /no such record/);
  await assert.rejects(redo({ reason: "  " }), /write a reason/);
  assert.deepEqual(platform, []);
});

test("AC-7: a fork failure does not touch the source night and records nothing", async () => {
  const { db, redo, platform, onFork } = await redoStand({
    sprites: {
      fork: async () => {
        throw new Error("409 fork_source_busy");
      },
    },
  });
  const snapshot = () => [db.listRuns(), db.listDecisions("run-night-1"), db.listCards(), db.getDecision("d1")];
  const before = snapshot();

  await assert.rejects(redo(), /fork was not created: 409 fork_source_busy/);
  assert.deepEqual(snapshot(), before);
  assert.deepEqual(onFork(), []);
  assert.match(platform.join(), /^destroy redo-/, "the unfinished fork is removed");
});

test("a second redo of a decision: only its card is on, the previous and the foreign ones are not rewritten", async () => {
  const { db, redo } = await questionStand();
  const first = await redo({ answers: { [question]: "Postgres" } });
  const [old] = db.activeCards();
  // id d10 starts with d1: only the colon after the decision id tells a foreign card apart
  const other = { ...old!, id: "redo-d10-x", source: "redo:d10:x" };
  db.addCards([other]);
  const second = await redo({ reason: "SQLite is enough", answers: { [question]: "SQLite" }, replaceFork: true });

  const cards = new Map(db.listCards().map((card) => [card.id, card]));
  assert.equal(cards.size, 3);
  assert.deepEqual(cards.get(old!.id), { ...old, active: false });
  assert.deepEqual(cards.get(other.id), other);
  const fresh = cards.get(`redo-d1-${second}`);
  assert.deepEqual(
    [fresh?.source, fresh?.why, fresh?.chosen, fresh?.rejected, fresh?.active],
    [`redo:d1:${second}`, "SQLite is enough", "SQLite", ["Redis (Recommended)", "Postgres"], true],
  );
  assert.deepEqual(db.listDecisions(first)[0]?.cardIds, [old!.id]);
});

test("the owner turned off the previous redo card: a new redo still gives a card that is on", async () => {
  const { db, redo } = await redoStand();
  const first = await redo();
  db.disableCard(`redo-d1-${first}`);
  const second = await redo({ replaceFork: true });

  assert.deepEqual(db.activeCards().map((card) => card.id), [`redo-d1-${second}`]);
});

test("the previous fork is deleted only with the owner's consent; a decision of the fork itself is not redone", async () => {
  const { db, redo, platform } = await redoStand();
  const first = await redo();
  await assert.rejects(redo(), /confirm deleting/);
  const copy = db.listDecisions(first)[0]!;
  await assert.rejects(redo({ decisionId: copy.id, replaceFork: true }), /already a redo/);
  platform.length = 0;

  const second = await redo({ replaceFork: true });
  assert.deepEqual(platform, [`destroy redo-${first}`, `fork work d1 redo-${second}`]);
});

test("the previous fork was not deleted: refusal with a reason before a new fork; it is already gone: the redo goes on", async () => {
  let failure = new PlatformError(500, "internal");
  const { db, redo, platform } = await redoStand({
    sprites: {
      destroy: async () => {
        throw failure;
      },
    },
  });
  const first = await redo();
  platform.length = 0;

  await assert.rejects(redo({ replaceFork: true }), new RegExp(`redo-${first} was not deleted: 500 internal`));
  assert.deepEqual(platform, []);
  assert.equal(db.listRuns().length, 2);

  failure = new PlatformError(404, "not_found");
  const second = await redo({ replaceFork: true });
  assert.deepEqual(platform, [`fork work d1 redo-${second}`]);
});

/** Redo on a stand where fork answers 402 free_plan_limit the first refusals times. */
async function fullPlan(destroy?: Sprites["destroy"]) {
  const plan = { refusals: 0, forks: 0, pauses: [] as number[] };
  const stood = await redoStand({
    // the other pauses are of reading the fake fork's events: 5 s is not among them
    pause: async (ms) => void (ms === 5000 && plan.pauses.push(ms)),
    sprites: {
      ...(destroy && { destroy }),
      fork: async () => {
        plan.forks++;
        if (plan.refusals-- > 0) throw new PlatformError(402, "free_plan_limit");
      },
    },
  });
  return { ...stood, plan };
}

const noRoom = /fork was not created: the free plan allows at most three Sprites: delete one or retry in a minute/;

test("the slot of the deleted fork is still taken: 402 is retried every 5 s, the redo starts", async () => {
  // and when destroy answered 404: the previous fork is gone, but its slot may still be taken
  for (const destroy of [undefined, async () => Promise.reject(new PlatformError(404, "not_found"))]) {
    const { db, redo, plan } = await fullPlan(destroy);
    await redo();
    Object.assign(plan, { refusals: 2, forks: 0, pauses: [] });

    const second = await redo({ replaceFork: true });
    assert.equal(db.getRun(second)?.sprite, `redo-${second}`);
    assert.equal(plan.forks, 3);
    assert.deepEqual(plan.pauses, [5000, 5000]);
  }
});

test("the slot never got free: after 90 s of retries the previous refusal", async () => {
  const { db, redo, plan } = await fullPlan();
  await redo();
  Object.assign(plan, { refusals: Infinity, forks: 0, pauses: [] });

  await assert.rejects(redo({ replaceFork: true }), noRoom);
  assert.equal(plan.pauses.reduce((sum, ms) => sum + ms, 0), 90_000);
  assert.equal(plan.forks, 19);
  assert.equal(db.listRuns().length, 2);
});

test("402 without a previous fork: refusal without retries", async () => {
  const { redo, plan } = await fullPlan();
  plan.refusals = Infinity;

  await assert.rejects(redo(), noRoom);
  assert.equal(plan.forks, 1);
  assert.deepEqual(plan.pauses, []);
});

test("a deputy restart before delivery: the fork gets the same owner answer, the continuation is not spent", async () => {
  const stood = flaky([{ events: done }], [{ status: "deferred", runId: "run-old", lastSeq: 3 }, {}]);
  const { db } = stood;
  db.createRun({ id: "run-old", sprite: "work", task: task.task, rules, limits });
  db.updateRun("run-old", { status: "done" });
  db.createRun({ id: "run-night-1", sprite: "redo-1", task: task.task, rules, limits, parentRunId: "run-old" });
  db.handleEvent("run-night-1", 3, () => {
    db.updateRun("run-night-1", { sessionId: "sess-night-1" });
    db.createDecision({
      id: "d9", runId: "run-night-1", toolUseId: "toolu_night_1", category: "dependency", tool: "Bash", input: {},
      status: "decided",
    });
    db.recordResult("d9", { verdict: { kind: "deny", reason: "the owner's words" } });
  });
  await stood.night.recover();
  await stood.night.settled();

  assert.deepEqual(stood.sent.map((r) => r.mode === "resume" && r.verdict.reason), ["the owner's words"]);
  assert.equal(db.getRun("run-night-1")?.continued, false);
  assert.deepEqual(stood.result(), ["done", null]);
});

const heldEvents: RunnerEvent[] = recorded.filter((e) => e.type === "held" || e.type === "started" || e.type === "done");
const heldOf = (db: ReturnType<typeof openDb>) => db.listDecisions("run-night-1").find((d) => d.status === "held")!;
const hold = { kind: "hold", reason: "Held for the owner" };

test("ADR-0031: a held one gets a summary, an allow answer does not change hold, a repeated event makes no second call", async () => {
  const events = heldEvents.flatMap<RunnerEvent>((e) => (e.type === "held" ? [e, e] : [e]));
  const asked: string[] = [];
  const { db, night } = stand(events, {
    decide: async ({ tool, category }) => {
      asked.push(`${tool} ${category}`);
      return { verdict: { kind: "allow", reason: "yes" }, summary: "Sends the code", basis: "cards", cardIds: ["c1"], needsOwner: true };
    },
  });
  await night.start(task);
  await night.settled();

  const { summary, verdict, basis, cardIds, needsOwner, checkpointId } = heldOf(db);
  assert.equal(summary, "Sends the code");
  assert.deepEqual(verdict, hold);
  assert.deepEqual([basis, cardIds, needsOwner, checkpointId], [null, null, null, null]);
  assert.deepEqual(asked, ["Bash irreversible"]);
});

test("ADR-0031: a failure of decide or of the model leaves summary empty, the night goes on", async () => {
  const failures: NightDeps["decide"][] = [
    async () => Promise.reject(new Error("no model")),
    makeDecide({ cards: () => [], judge: async () => null, now: () => new Date() }),
  ];
  for (const failing of failures) {
    const { db, night } = stand(heldEvents, { decide: failing });
    await night.start(task);
    await night.settled();
    assert.equal(heldOf(db).summary, null);
    assert.deepEqual(heldOf(db).verdict, hold);
    assert.equal(db.getRun("run-night-1")?.status, "done");
  }
});

test("ADR-0031: while decide is thinking the night reads on, and settled waits for it", async () => {
  let think!: () => void;
  const thinking = new Promise<void>((resolve) => (think = resolve));
  const { db, night } = stand(heldEvents, {
    decide: async (input) => (await thinking, { ...(await decide(input)), summary: "Sends the code" }),
  });
  await night.start(task);
  let settled = false;
  const done = night.settled().then(() => (settled = true));
  await new Promise(setImmediate);
  assert.equal(db.getRun("run-night-1")?.status, "done");
  assert.equal(settled, false);
  think();
  await done;
  assert.equal(heldOf(db).summary, "Sends the code");
});

test("INV-17: Claude's arguments from a held call do not go into the model request", async () => {
  const sent: unknown[] = [];
  const client = { apiKey: "k", messages: { parse: async (params: unknown) => (sent.push(params), { stop_reason: "refusal" }) } };
  const events = heldEvents.map((e) =>
    e.type === "held" ? { ...e, input: { command: "git push", description: "Claude argument" } } : e,
  );
  const judge = makeJudge(client as never, async () => {});
  const { night } = stand(events, { decide: makeDecide({ cards: () => [], judge, now: () => new Date() }) });
  await night.start(task);
  await night.settled();
  assert.match(JSON.stringify(sent), /git push/);
  assert.doesNotMatch(JSON.stringify(sent), /Claude argument/);
});
