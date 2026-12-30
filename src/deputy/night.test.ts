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

const rules = { apiPaths: ["src/api"], schemaPaths: ["migrations"], projectType: "хакатон" };
const limits = { maxTurns: 100, maxBudgetUsd: 5, maxHours: 8 };
const task = { task: "сделай очередь писем", rules, limits };

const decide: Decide = async ({ tool }) => ({
  verdict: { kind: tool === "Bash" ? "deny" : "allow", reason: `решено про ${tool}` },
  summary: `Вызов ${tool}`,
  basis: "none",
  cardIds: [],
  needsOwner: false,
});

/** Поддельные соседи night: всё, что они видят, пишется в steps. */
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
    return `${d?.status} ${d?.verdict?.kind ?? "без итога"}`;
  };
  const runner: Runner = {
    run: async (request) => {
      requests.push(request);
      if (request.mode !== "resume") return void steps.push(request.mode);
      const answered = db.listDecisions(request.runId).find((d) => d.toolUseId === request.toolUseId);
      steps.push(`resume ${request.toolUseId} ${state(answered?.id ?? "")}`);
    },
    state: async () => ({ // файл событий на work цел
      status: "done", runId: "run-night-1", sessionId: "sess-night-1", lastSeq: db.getRun("run-night-1")?.lastSeq ?? 0,
    }),
    stop: async () => void steps.push("stop"),
    // как настоящий runner: после deferred молчит, пока на этот вызов не ответили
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

/** Двигает часы ночи вместе с подставными таймерами и даёт отработать промисам. */
const elapser = (later: (ms: number) => void) => async (ms: number) => {
  later(ms);
  mock.timers.tick(ms);
  await new Promise(setImmediate);
};

test("AC-2: записанная ночь проходит без вмешательства, порядок шагов соблюдён", async () => {
  const { db, night, steps } = stand();
  assert.equal(await night.start(task), "run-night-1");
  await night.settled();

  // d4 занят отложенным действием между третьим и четвёртым решением
  const step = (n: number, id: string, tool: string, kind: string) => [
    `checkpoint work ${id} pending без итога`,
    `decide ${tool}`,
    `resume toolu_night_${n} decided ${kind}`,
  ];
  assert.deepEqual(steps, [
    "hold run-night-1 15",
    "start",
    ...step(1, "d1", "Bash", "deny"),
    ...step(2, "d2", "Write", "allow"),
    ...step(3, "d3", "AskUserQuestion", "allow"),
    "decide Bash", // отложенное: только описание (ADR-0031), без чекпоинта и resume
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

test("все решения ночи записаны: принятые, отложенное и проскочившее", async () => {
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
  assert.equal(first?.summary, "Вызов Bash");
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
    verdict: { kind: "deny", reason: "решено про Bash" },
  });
});

async function collect(events: AsyncIterable<RunnerEvent>) {
  const seen: RunnerEvent[] = [];
  for await (const event of events) seen.push(event);
  return seen;
}

const short = (...types: string[]) => recorded.filter((e) => e.seq <= 3 || types.includes(e.type));

test("AC-24: чекпоинт не создался — решение принимается, причина записана", async () => {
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

test("stopped от runner останавливает запуск с причиной", async () => {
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

test("сбой: запуск failed, решение без ответа остаётся pending, keep-awake отпущен", async () => {
  const { db, night, steps, requests } = stand(recorded, {
    decide: async () => {
      throw new Error("decide упал");
    },
  });
  await night.start(task);
  await night.settled();

  assert.equal(requests.length, 1, "сбой не становится разрешением: resume не отправлен");
  assert.equal(db.listDecisions("run-night-1")[0]?.status, "pending");
  assert.deepEqual([db.getRun("run-night-1")?.status, db.getRun("run-night-1")?.stopReason], ["failed", "decide упал"]);
  assert.equal(steps.at(-1), "release run-night-1");
});

test("поток закрылся до done — запуск failed; чужие события пропущены", async () => {
  const foreign = recorded.map((e) => ({ ...e, runId: "run-old" }));
  const { db, night } = stand([...foreign.filter((e) => e.type !== "deferred"), ...recorded.slice(0, 2)]);
  await night.start(task);
  await night.settled();

  assert.equal(db.listDecisions("run-night-1").length, 0);
  assert.equal(db.getRun("run-night-1")?.lastSeq, 2);
  assert.equal(db.getRun("run-night-1")?.status, "failed");
});

test("keep-awake продлевается каждые 10 минут и не продлевается после конца", async () => {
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
      state: async () => assert.fail("обрыва не было"),
      stop: async () => assert.fail("время не вышло"),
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

test("keep-awake по умолчанию — команды sprite-env", async () => {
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

test("keep-awake: начатое продление заканчивается раньше отпускания, сбой не ломает очередь", async () => {
  const calls: string[] = [];
  let fail: (error: Error) => void = () => {};
  const keepAwake = makeKeepAwake((args) => {
    calls.push(args.join(" "));
    if (calls.length > 1) return Promise.resolve();
    return new Promise((_, reject) => {
      fail = reject;
    });
  });
  const hold = assert.rejects(keepAwake.hold("run-1", 15), /нет связи/);
  const release = keepAwake.release("run-1");
  await new Promise(setImmediate);
  assert.deepEqual(calls, ["keep-awake --for 15m"]);
  fail(new Error("нет связи"));
  await Promise.all([hold, release]);
  assert.deepEqual(calls, ["keep-awake --for 15m", "keep-awake --release"]);
});

test("keep-awake: аренда одна на машину — отпускается после последней ночи", async () => {
  const calls: string[] = [];
  const keepAwake = makeKeepAwake(async (args) => void calls.push(args.join(" ")));
  await keepAwake.hold("run-1", 15);
  await keepAwake.hold("run-2", 15);
  await keepAwake.release("run-1");
  assert.deepEqual(calls, ["keep-awake --for 15m", "keep-awake --for 15m"]);
  await keepAwake.release("run-2");
  assert.equal(calls.at(-1), "keep-awake --release");
});

test("клиент runner: адрес, POST /run и поток /events с пустыми строками и разрывами посреди строки", async () => {
  const [first, second] = recorded;
  const body = `${JSON.stringify(first)}\n\n${JSON.stringify(second)}\n`;
  const bytes = new TextEncoder().encode(body);
  const calls: [string, string | undefined][] = [];
  const fetcher: typeof fetch = async (url, init) => {
    calls.push([String(url), init?.body as string | undefined]);
    if (init?.method === "POST") return new Response(null, { status: calls.length > 2 ? 409 : 202 });
    return new Response(new ReadableStream({
      start: (stream) => {
        // по 7 байт: режем и строки, и двухбайтные буквы
        for (let i = 0; i < bytes.length; i += 7) stream.enqueue(bytes.slice(i, i + 7));
        stream.close();
      },
    }));
  };
  const runner = makeRunner("work", fetcher);
  const request: RunRequest = {
    runId: "r1", rules, limits: { maxTurns: 1, maxBudgetUsd: 1 }, mode: "start", prompt: "задача",
  };

  await runner.run(request);
  assert.deepEqual(await collect(runner.events(5)), [first, second]);
  await assert.rejects(runner.run(request), /409/);
  assert.deepEqual(calls.slice(0, 2), [
    ["http://runner--work.sprite.internal/run", JSON.stringify(request)],
    ["http://runner--work.sprite.internal/events?after=5", undefined],
  ]);
});

/** Клиент runner против настоящего локального сервера: сокеты живые, их обрывает конец теста. */
async function serve(t: TestContext, server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => void server.close().closeAllConnections());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return makeRunner("work", (url, init) => fetch(base + new URL(String(url)).pathname, init));
}

test("GET /events: пустые строки держат соединение, тишина рвёт его", async (t) => {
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

  // пока потребитель занят событием, тишина не считается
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
    // настоящий сокет: даём строке дойти
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(broken, false);
  t.mock.timers.tick(60_000);
  await rejected;
});

test("POST /run, POST /stop и GET /state: без ответа или без конца тела рвутся через 30 с", async (t) => {
  let heard = () => {};
  let half = false; // заголовки и начало тела есть, конца нет
  const server = createServer((_, res) => {
    if (half) res.writeHead(200).write("{");
    heard();
  });
  const runner = await serve(t, server);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const request: RunRequest = {
    runId: "r1", rules, limits: { maxTurns: 1, maxBudgetUsd: 1 }, mode: "start", prompt: "задача",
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
    // настоящий сокет: даём дойти заголовкам, а потом — обработчику отказа, если запрос уже оборван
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
 * Поддельный runner со сценарием: каждое подключение к /events отдаёт следующий отрезок и рвётся
 * (broken — ошибкой, silent — остаётся открытым и молчит, иначе закрытием); /state отдаёт следующее состояние, последнее повторяется.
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
        if (fail(request, sent.length)) throw new Error("runner: POST /run ответил 409");
      },
      state: async () => {
        const next = states.length > 1 ? states.shift() : states[0];
        if (next instanceof Error) throw next;
        const lastSeq = stood.db.getRun("run-night-1")?.lastSeq ?? 0; // файл событий на work цел
        return { status: "running", runId: "run-night-1", sessionId: "sess-night-1", lastSeq, ...next };
      },
      stop: async () => void stood.steps.push("stop"),
      events: async function* (after) {
        // с начала при непустом last_seq читают только ради ходов: отдаём уже обработанное
        const lastSeq = stood.db.getRun("run-night-1")?.lastSeq ?? 0;
        if (after === 0 && lastSeq) return yield* recorded.filter((e) => e.seq <= lastSeq);
        afters.push(after);
        const segment = segments.shift() ?? {};
        yield* segment.events ?? [];
        if (segment.silent) await (segment.silent === true ? new Promise(() => {}) : segment.silent);
        if (segment.broken) throw new Error("соединение оборвано");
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

test("AC-21: обрыв и повтор событий — переподключение с последнего номера, ничего дважды", async () => {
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

test("AC-21: runner недоступен — паузы растут, потом failed", async () => {
  const { night, delays, result } = flaky([], [new Error("нет связи")]);
  await night.start(task);
  await night.settled();

  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  assert.deepEqual(result(), ["failed", "the event stream closed before the night ended"]);
});

test("AC-23: work перезапустился — сессия продолжена один раз с ответом на последний вызов", async () => {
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

test("AC-23: work упал снова — запуск failed", async () => {
  const { night, resumes, result } = flaky([{ events: seq(1, 3), broken: true }], [{ status: "error" }]);
  await night.start(task);
  await night.settled();

  assert.equal(resumes().length, 2);
  assert.deepEqual(result(), ["failed", "work restarted again"]);
});

/** work перезапустился между отрезками; marks — признак продолжения в базе на каждый POST /run. */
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

test("AC-23: признак продолжения записан в базу к моменту POST /run", async () => {
  const { marks } = await restarted([{ events: seq(1, 3), broken: true }, { events: done }]);

  assert.deepEqual(marks, [false, false, true]);
});

test("AC-23: work упал после started до первой паузы — один continue с остатком лимитов, ночь идёт дальше", async () => {
  const { marks, sent, result } = await restarted([{ events: seq(1), broken: true }, { events: [...seq(2, 3), ...done] }]);

  assert.deepEqual(sent.map((r) => r.mode), ["start", "continue", "resume"]);
  assert.deepEqual(sent[1], {
    runId: "run-night-1", rules, limits: { maxTurns: 100, maxBudgetUsd: 5 }, mode: "continue", sessionId: "sess-night-1",
  });
  assert.deepEqual(marks, [false, true, true]);
  assert.deepEqual(result(), ["done", null]);
});

test("AC-23: после continue work упал снова — запуск failed, второго continue нет", async () => {
  const { night, sent, result } = flaky([{ events: seq(1), broken: true }], [{ status: "idle" }]);
  await night.start(task);
  await night.settled();

  assert.deepEqual(sent.map((r) => r.mode), ["start", "continue"]);
  assert.deepEqual(result(), ["failed", "work restarted again"]);
});

test("событие error без обрыва: ход потерян — продолжаем, идёт сам — не трогаем", async () => {
  const run = async (status: "error" | "running") => {
    const stood = flaky([{ events: [...seq(1, 3, 19), ...done] }], [{ status }]);
    await stood.night.start(task);
    await stood.night.settled();
    return stood.resumes().length;
  };
  assert.equal(await run("error"), 2);
  assert.equal(await run("running"), 1);
});

test("AC-23: error до started повторяется — один повторный start, затем failed", async () => {
  const errors = [1, 2, 3].map((n) => RunnerEventSchema.parse({
    seq: n, ts: "2026-12-26T23:00:00Z", runId: "run-night-1", type: "error", message: "SDK не запустился",
  }));
  const { night, sent, result } = flaky([{ events: errors }], [{ status: "error", sessionId: null }]);
  await night.start(task);
  await night.settled();

  assert.deepEqual(sent.map((r) => r.mode), ["start", "start"]);
  assert.deepEqual(result(), ["failed", "work restarted again"]);
});

test("AC-21: после error /state не ответил, а поток открыт — переподключаемся и сверяемся", async () => {
  const { night, afters, resumes, result } = flaky(
    [{ events: seq(1, 3, 19), silent: true }, { events: done }],
    [new Error("нет связи"), { status: "error" }],
  );
  await night.start(task);
  await night.settled();

  assert.deepEqual(afters, [0, 19]);
  assert.equal(resumes().length, 2);
  assert.deepEqual(result(), ["done", null]);
});

test("resume не дошёл — отправляем снова; на 409 смотрим /state", async () => {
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

test("resume не принят ни разу — запуск failed", async () => {
  const { night, resumes, result } = flaky(
    [{ events: seq(1, 3) }], [{ status: "deferred" }], (request) => request.mode === "resume",
  );
  await night.start(task);
  await night.settled();

  assert.equal(resumes().length, 8);
  assert.deepEqual(result(), ["failed", "runner: POST /run ответил 409"]);
});

/** База, какой её оставил упавший deputy: запуск идёт, решение d1 записано до seq 3. */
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

/** Упал после записи итога: дошёл ли resume, по базе не видно. */
async function recoverDecided(stood: ReturnType<typeof flaky>) {
  crashed(stood, { verdict: { kind: "allow", reason: "да" } });
  stood.db.setDecisionStatus("d1", "decided");
  await stood.night.recover();
  await stood.night.settled();
}

test("AC-22: после перезапуска решение pending решается заново и ночь продолжается", async () => {
  const stood = flaky([{ events: done }]);
  crashed(stood);
  await stood.night.recover();
  await stood.night.settled();

  assert.deepEqual(stood.steps, [
    "hold run-night-1 15", "checkpoint work d1 pending без итога", "decide Bash", "release run-night-1",
  ]);
  assert.deepEqual(stood.resumes(), ["toolu_night_1"]);
  assert.deepEqual(stood.afters, [3]);
  assert.equal(stood.db.getDecision("d1")?.status, "decided");
  assert.deepEqual(stood.result(), ["done", null]);
});

test("AC-22: записанный чекпоинт и итог не повторяются, resume отправляется", async () => {
  const stood = flaky([{ events: done }]);
  crashed(stood, { checkpointId: "d1", verdict: { kind: "deny", reason: "записано" } });
  await stood.night.recover();
  await stood.night.settled();

  assert.deepEqual(stood.steps, ["hold run-night-1 15", "release run-night-1"]);
  assert.deepEqual(stood.sent.map((r) => r.mode === "resume" && r.verdict.reason), ["записано"]);
});

test("AC-22: итог есть, а resume не дошёл — runner ждёт, отправляем снова", async () => {
  const stood = flaky([{ events: done }], [{ status: "deferred", lastSeq: 3 }]);
  await recoverDecided(stood);

  assert.deepEqual(stood.resumes(), ["toolu_night_1"]);
  assert.deepEqual(stood.result(), ["done", null]);
  assert.equal(stood.db.getRun("run-night-1")?.continued, false); // ответ на deferred — не продолжение
});

test("AC-22: resume дошёл — после перезапуска только дочитываем; runner молчит — ждём его", async () => {
  const stood = flaky([{ events: done }], [new Error("work просыпается"), { lastSeq: 9 }]);
  await recoverDecided(stood);

  assert.deepEqual(stood.sent, []);
  assert.deepEqual(stood.afters, [3]);
  assert.deepEqual(stood.result(), ["done", null]);
});

test("AC-22: deputy упал до POST /run — запуск отправляется заново; законченные не трогаем", async () => {
  const stood = flaky([{ events: [...seq(1), ...done] }], [{ status: "idle", runId: null }]);
  stood.db.createRun({ id: "run-old", sprite: "work", task: "старая", rules, limits });
  stood.db.updateRun("run-old", { status: "done" });
  stood.db.createRun({ id: "run-night-1", sprite: "work", task: task.task, rules, limits });
  await stood.night.recover();
  await stood.night.settled();

  assert.deepEqual(stood.sent.map((r) => [r.mode, r.runId]), [["start", "run-night-1"]]);
  assert.deepEqual(stood.result(), ["done", null]);
});

test("AC-23: перезапуск deputy не даёт второго продолжения", async () => {
  let release = () => {};
  const silent = new Promise<void>((resolve) => void (release = resolve));
  const stood = flaky([{ events: seq(1, 3), broken: true }, { silent }], [{ status: "idle", runId: null }]);
  await stood.night.start(task);
  while (stood.afters.length < 2) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stood.resumes().length, 2);

  // прежний deputy брошен на молчащем потоке, новый поднимает ту же базу
  const sent: RunRequest[] = [];
  const restarted = stand([], {
    db: stood.db,
    runner: () => ({
      run: async (request) => void sent.push(request),
      state: async () => ({ status: "idle", runId: null, sessionId: null, lastSeq: 3 }), // файл событий цел
      events: async function* (after) {
        if (after === 0) yield* seq(1, 3); // пересчёт ходов после перезапуска
      },
      stop: async () => assert.fail("время не вышло"),
    }),
  });
  await restarted.night.recover();
  await restarted.night.settled();

  assert.deepEqual(sent, []);
  assert.deepEqual(stood.result(), ["failed", "work restarted again"]);
  release(); // иначе таймер keep-awake брошенной ночи не даст тестам выйти
  await stood.night.settled();
});

test("AC-22: перезапуск deputy и ответ на deferred признак не ставят", async () => {
  const stood = flaky([{ events: done }]);
  crashed(stood);
  await stood.night.recover();
  await stood.night.settled();

  assert.deepEqual(stood.resumes(), ["toolu_night_1"]);
  assert.equal(stood.db.getRun("run-night-1")?.continued, false);
});

test("AC-25: модель молчит — в resume уходит hold с основанием error", async () => {
  const stood = flaky([{ events: [...seq(1, 3), ...done] }], [{}], () => false, {
    decide: makeDecide({ cards: () => [], judge: async () => null, now: () => new Date("2026-12-26T22:00:00Z") }),
  });
  await stood.night.start(task);
  await stood.night.settled();

  assert.equal(stood.sent[1]?.mode === "resume" && stood.sent[1].verdict.kind, "hold");
  assert.equal(stood.db.listDecisions("run-night-1")[0]?.basis, "error");
});

test("клиент runner: POST /stop", async () => {
  const calls: string[] = [];
  const runner = makeRunner("work", async (url, init) => {
    calls.push(`${init?.method} ${url}`);
    return new Response(null, { status: calls.length > 1 ? 409 : 202 });
  });
  await runner.stop();
  await assert.rejects(runner.stop(), /409/);
  assert.equal(calls[0], "POST http://runner--work.sprite.internal/stop");
});

test("клиент runner: GET /state", async () => {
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

/** Два отрезка с расходом и done: что ушло в runner и чем кончилась ночь. */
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

test("AC-26: на каждый отрезок уходит остаток ходов и бюджета", async () => {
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

test("AC-26: ходы кончились — отрезок не стартует, stopped с причиной turns", async () => {
  const { end, requests, db } = await nightWith({ maxTurns: spentFirst.turns });
  assert.deepEqual(requests.map((r) => r.mode), ["start"]);
  assert.deepEqual(end, ["stopped", "turns"]);
  assert.equal(db.listDecisions("run-night-1")[0]?.status, "decided");
});

test("AC-26: бюджет кончился — отрезок не стартует, stopped с причиной budget", async () => {
  const { end, requests } = await nightWith({ maxBudgetUsd: spentFirst.costUsd });
  assert.deepEqual(requests.map((r) => r.mode), ["start"]);
  assert.deepEqual(end, ["stopped", "budget"]);
});

test("AC-26: время вышло между отрезками — resume не отправлен, причина time", async () => {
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

test("AC-26: время вышло посреди хода — POST /stop, причина time; чужой ход не трогаем", async () => {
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

// первый /state после принятого запроса не отвечает — прерывание повторяется
for (const lost of [0, 1]) {
  test(`время вышло, пока resume был в пути, а он принят: свой ход прерван (сбоев /state: ${lost})`, async () => {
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
          if (accepted && failures-- > 0) throw new Error("обрыв");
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

test("AC-26: после перезапуска остаток считается по базе и событиям runner", async () => {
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

test("AC-26: события для подсчёта ходов не читаются — отрезок не стартует, запуск failed", async () => {
  const stood = flaky([], [{}], () => false, {
    runner: () => ({
      run: async () => assert.fail("остаток неизвестен"),
      state: async () => ({ status: "deferred", runId: "run-night-1", sessionId: "sess-night-1", lastSeq: 3 }),
      stop: async () => {},
      events: async function* () {},
    }),
  });
  await recoverDecided(stood);
  assert.equal(stood.result()[0], "failed");
});

for (const status of ["running", "idle"] as const) {
  test(`файл событий на work откатан (${status}): поток не читаем, запуск failed, свой ход прерван`, async () => {
    const stood = flaky([{ silent: true }], [{ status, lastSeq: 2 }]);
    await recoverDecided(stood);

    assert.deepEqual(stood.sent, []);
    assert.deepEqual(stood.afters, []);
    assert.equal(stood.steps.includes("stop"), status === "running");
    assert.deepEqual(stood.result(), ["failed", "work lost events: the runner's last is 2, already read 3"]);
  });
}

test("файл событий пропал перед resume: ходы не считаем по пустому потоку, запуск failed", async () => {
  const stood = flaky([{ silent: true }], [{ status: "idle", runId: null, lastSeq: 0 }]);
  crashed(stood);
  await stood.night.recover();
  await stood.night.settled();

  assert.deepEqual(stood.sent, []);
  assert.deepEqual(stood.result(), ["failed", "work lost events: the runner's last is 0, already read 3"]);
});

// пустой last_seq — зависает чтение после него, непустой с решением pending — подсчёт ходов
for (const counting of [false, true]) {
  test(`время вышло, а хода нет и поток молчит${counting ? " (подсчёт ходов)" : ""}: stopped по времени`, async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const stood = stand([], {
      runner: () => ({
        run: async () => assert.fail("время вышло"),
        state: async () => ({ status: "deferred", runId: "run-night-1", sessionId: "sess-night-1", lastSeq: 3 }),
        stop: async () => assert.fail("хода нет"),
        // открытое соединение без событий: кончается только по signal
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
    await elapse(0); // recover только начал ночь: даём завести часы
    await elapse(limits.maxHours * 3_600_000);
    assert.equal(db.getRun("run-night-1")?.status, "running");
    await elapse(30_000);
    await stood.night.settled();

    const run = db.getRun("run-night-1");
    assert.deepEqual([run?.status, run?.stopReason], ["stopped", "time"]);
    mock.timers.reset();
  });
}

test("клиент runner: signal обрывает открытый GET /events", async () => {
  const expired = new AbortController();
  const runner = makeRunner("work", async (_url, init) => new Response(new ReadableStream({
    start: (stream) => init?.signal?.addEventListener("abort", () => stream.error(init.signal?.reason)),
  })));
  const reading = assert.rejects(async () => {
    for await (const event of runner.events(0, expired.signal)) assert.fail(event.type);
  }, /хватит/);
  await new Promise(setImmediate);
  expired.abort(new Error("хватит"));
  await reading;
});

/** Законченная ночь с одним решением и поддельные Sprites; runner форка помнит события исходной ночи. */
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
      stop: async () => assert.fail("время не вышло"),
      events: async function* (after) {
        if (sprite !== "work") afters.push(after);
        yield* (sprite === "work" ? night1 : forkLog).filter((e) => e.seq > after);
      },
    }),
  });
  await stood.night.start(task);
  await stood.night.settled();
  const redo = async (args: Partial<Parameters<typeof stood.night.redo>[0]> = {}) => {
    const runId = await stood.night.redo({ decisionId: "d1", reason: "Redis не берём", replaceFork: false, ...args });
    await stood.night.settled();
    return runId;
  };
  const onFork = () => sent.filter(([sprite]) => sprite !== "work");
  return { ...stood, redo, platform, sent, onFork, afters, judged: () => judged };
}

const allow: Decide = async (input) => ({ ...(await decide(input)), verdict: { kind: "allow", reason: "да" } });

test("AC-7: переделка — форк с чекпоинта, та же сессия с ответом владельца, новый связанный запуск", async () => {
  const { db, redo, platform, onFork, afters, judged } = await redoStand({ decide: allow });
  const before = db.getRun("run-night-1");
  const runId = await redo();

  assert.deepEqual(platform, [`fork work d1 redo-${runId}`]);
  assert.equal(judged(), 1, "ответ владельца идёт без decide");
  const reason = "Redis не берём\nPick another way yourself and continue the task";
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
  assert.deepEqual(db.getRun("run-night-1"), before, "исходная ночь не тронута");
  assert.deepEqual([db.getDecision("d1")?.ownerVerdict, db.getDecision("d1")?.ownerReason], ["redo", "Redis не берём"]);
  assert.equal(db.listDecisions(runId)[0]?.verdict?.reason, "Redis не берём", "указание Claude на страницу не идёт");
  const [card] = db.activeCards();
  assert.deepEqual(
    [card?.source, card?.why, card?.chosen, card?.rejected, card?.projectType],
    [`redo:d1:${runId}`, "Redis не берём", null, ["сделать"], "хакатон"],
  );
});

test("A-63: start и redo пишут app_url каждый для своего Sprite; без appUrl поле пустое", async () => {
  const { db, redo } = await redoStand({ appUrl: (sprite) => `https://${sprite}-abc12.sprites.app` });
  const runId = await redo();
  assert.equal(db.getRun("run-night-1")?.appUrl, "https://work-abc12.sprites.app");
  assert.equal(db.getRun(runId)?.appUrl, `https://redo-${runId}-abc12.sprites.app`);

  const bare = await redoStand();
  const bareId = await bare.redo();
  assert.deepEqual([bare.db.getRun("run-night-1")?.appUrl, bare.db.getRun(bareId)?.appUrl], [null, null]);
});

test("AC-7: запрещённое переделывается в разрешённое, причина — только слова владельца", async () => {
  const { db, redo, onFork } = await redoStand();
  await redo({ reason: "Redis можно" });

  const [, request] = onFork()[0]!;
  assert.deepEqual(request.mode === "resume" && request.verdict, { kind: "allow", reason: "Redis можно" });
  assert.equal(db.activeCards()[0]?.chosen, "сделать");
});

const question = "Где хранить очередь?";

/** Ночь, где решение — ответ на вопрос: выбран Redis. */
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
      verdict: { kind: "answer", reason: "рекомендация", answers: { [question]: "Redis (Recommended)" } },
    }),
  });
}

test("AC-7: вопрос переделывается выбранным вариантом; без него — отказ до форка", async () => {
  const { db, redo, onFork, platform } = await questionStand();

  await assert.rejects(redo(), /pick a new answer/);
  await assert.rejects(redo({ answers: { "другое?": "Postgres" } }), /pick a new answer/);
  for (const empty of ["", "  ", [], ["Postgres", " "]]) {
    await assert.rejects(redo({ answers: { [question]: empty } }), /pick a new answer/);
  }
  assert.deepEqual(platform, []);
  await redo({ answers: { [question]: "Postgres" } });

  const [, request] = onFork()[0]!;
  assert.deepEqual(request.mode === "resume" && request.verdict, {
    kind: "answer", reason: "Redis не берём", answers: { [question]: "Postgres" },
  });
  const [card] = db.activeCards();
  assert.deepEqual(
    [card?.question, card?.chosen, card?.rejected, card?.recommended],
    [question, "Postgres", ["Redis (Recommended)"], "Redis (Recommended)"],
  );
});

test("AC-7: чекпоинта нет — отказ с причиной, форк не создаётся", async () => {
  const { redo, platform } = await redoStand({
    sprites: {
      checkpoint: async () => {
        throw new Error("503 storage_busy");
      },
    },
  });
  await assert.rejects(redo(), /no checkpoint: 503 storage_busy/);
  await assert.rejects(redo({ decisionId: "нет" }), /no such record/);
  await assert.rejects(redo({ reason: "  " }), /write a reason/);
  assert.deepEqual(platform, []);
});

test("AC-7: сбой форка не трогает исходную ночь и ничего не записывает", async () => {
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
  assert.match(platform.join(), /^destroy redo-/, "недоделанный форк убран");
});

test("вторая переделка решения: включена только её карточка, прежняя и чужая не переписаны", async () => {
  const { db, redo } = await questionStand();
  const first = await redo({ answers: { [question]: "Postgres" } });
  const [old] = db.activeCards();
  // id d10 начинается с d1: чужую карточку отличает только двоеточие после id решения
  const other = { ...old!, id: "redo-d10-x", source: "redo:d10:x" };
  db.addCards([other]);
  const second = await redo({ reason: "SQLite хватит", answers: { [question]: "SQLite" }, replaceFork: true });

  const cards = new Map(db.listCards().map((card) => [card.id, card]));
  assert.equal(cards.size, 3);
  assert.deepEqual(cards.get(old!.id), { ...old, active: false });
  assert.deepEqual(cards.get(other.id), other);
  const fresh = cards.get(`redo-d1-${second}`);
  assert.deepEqual(
    [fresh?.source, fresh?.why, fresh?.chosen, fresh?.rejected, fresh?.active],
    [`redo:d1:${second}`, "SQLite хватит", "SQLite", ["Redis (Recommended)", "Postgres"], true],
  );
  assert.deepEqual(db.listDecisions(first)[0]?.cardIds, [old!.id]);
});

test("прежнюю карточку переделки выключил владелец — новая переделка всё равно даёт включённую", async () => {
  const { db, redo } = await redoStand();
  const first = await redo();
  db.disableCard(`redo-d1-${first}`);
  const second = await redo({ replaceFork: true });

  assert.deepEqual(db.activeCards().map((card) => card.id), [`redo-d1-${second}`]);
});

test("прошлый форк удаляется только с согласия владельца; решение самого форка не переделывается", async () => {
  const { db, redo, platform } = await redoStand();
  const first = await redo();
  await assert.rejects(redo(), /confirm deleting/);
  const copy = db.listDecisions(first)[0]!;
  await assert.rejects(redo({ decisionId: copy.id, replaceFork: true }), /already a redo/);
  platform.length = 0;

  const second = await redo({ replaceFork: true });
  assert.deepEqual(platform, [`destroy redo-${first}`, `fork work d1 redo-${second}`]);
});

test("прошлый форк не удалился — отказ с причиной до нового форка; его уже нет — переделка идёт", async () => {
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

/** Переделка на стенде, где fork отвечает 402 free_plan_limit первые refusals раз. */
async function fullPlan(destroy?: Sprites["destroy"]) {
  const plan = { refusals: 0, forks: 0, pauses: [] as number[] };
  const stood = await redoStand({
    // другие паузы — у чтения событий поддельного форка: 5 с среди них нет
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

test("место удалённого форка ещё занято: 402 повторяется раз в 5 с, переделка начинается", async () => {
  // и когда destroy ответил 404: прошлого форка уже нет, а место может быть ещё занято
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

test("место так и не освободилось: после 90 с повторов — прежний отказ", async () => {
  const { db, redo, plan } = await fullPlan();
  await redo();
  Object.assign(plan, { refusals: Infinity, forks: 0, pauses: [] });

  await assert.rejects(redo({ replaceFork: true }), noRoom);
  assert.equal(plan.pauses.reduce((sum, ms) => sum + ms, 0), 90_000);
  assert.equal(plan.forks, 19);
  assert.equal(db.listRuns().length, 2);
});

test("402 без прошлого форка — отказ без повторов", async () => {
  const { redo, plan } = await fullPlan();
  plan.refusals = Infinity;

  await assert.rejects(redo(), noRoom);
  assert.equal(plan.forks, 1);
  assert.deepEqual(plan.pauses, []);
});

test("перезапуск deputy до доставки: в форк уходит тот же ответ владельца, продолжение не потрачено", async () => {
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
    db.recordResult("d9", { verdict: { kind: "deny", reason: "слова владельца" } });
  });
  await stood.night.recover();
  await stood.night.settled();

  assert.deepEqual(stood.sent.map((r) => r.mode === "resume" && r.verdict.reason), ["слова владельца"]);
  assert.equal(db.getRun("run-night-1")?.continued, false);
  assert.deepEqual(stood.result(), ["done", null]);
});

const heldEvents: RunnerEvent[] = recorded.filter((e) => e.type === "held" || e.type === "started" || e.type === "done");
const heldOf = (db: ReturnType<typeof openDb>) => db.listDecisions("run-night-1").find((d) => d.status === "held")!;
const hold = { kind: "hold", reason: "Held for the owner" };

test("ADR-0031: у held появляется summary, ответ allow не меняет hold, повтор события второго вызова не делает", async () => {
  const events = heldEvents.flatMap<RunnerEvent>((e) => (e.type === "held" ? [e, e] : [e]));
  const asked: string[] = [];
  const { db, night } = stand(events, {
    decide: async ({ tool, category }) => {
      asked.push(`${tool} ${category}`);
      return { verdict: { kind: "allow", reason: "да" }, summary: "Sends the code", basis: "cards", cardIds: ["c1"], needsOwner: true };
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

test("ADR-0031: сбой decide или модели оставляет summary пустым, ночь идёт дальше", async () => {
  const failures: NightDeps["decide"][] = [
    async () => Promise.reject(new Error("нет модели")),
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

test("ADR-0031: пока decide думает, ночь читает дальше, а settled его ждёт", async () => {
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

test("INV-17: доводы Claude из отложенного не уходят в запрос к модели", async () => {
  const sent: unknown[] = [];
  const client = { apiKey: "k", messages: { parse: async (params: unknown) => (sent.push(params), { stop_reason: "refusal" }) } };
  const events = heldEvents.map((e) =>
    e.type === "held" ? { ...e, input: { command: "git push", description: "довод Claude" } } : e,
  );
  const judge = makeJudge(client as never, async () => {});
  const { night } = stand(events, { decide: makeDecide({ cards: () => [], judge, now: () => new Date() }) });
  await night.start(task);
  await night.settled();
  assert.match(JSON.stringify(sent), /git push/);
  assert.doesNotMatch(JSON.stringify(sent), /довод Claude/);
});
