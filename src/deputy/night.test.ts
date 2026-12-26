import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { mock, test } from "node:test";
import { RunnerEventSchema, type Decide, type RunnerEvent, type RunRequest, type Sprites } from "../contract.ts";
import { openDb } from "./db.ts";
import { makeKeepAwake, makeNight, makeRunner, type NightDeps, type Runner } from "./night.ts";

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
  const db = openDb(":memory:");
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
      if (request.mode === "start") return void steps.push("start");
      const answered = db.listDecisions(request.runId).find((d) => d.toolUseId === request.toolUseId);
      steps.push(`resume ${request.toolUseId} ${state(answered?.id ?? "")}`);
    },
    // как настоящий runner: после deferred молчит, пока на этот вызов не ответили
    events: async function* () {
      for (const event of events) {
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
    now: () => new Date("2026-12-26T22:00:00Z"),
    newId: () => (ids++ ? `d${ids - 1}` : "run-night-1"),
    ...patch,
  });
  return { db, night, steps, requests };
}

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
  assert.deepEqual(decisions[3]?.verdict, { kind: "hold", reason: "Отложено до владельца" });
  assert.deepEqual(decisions[6]?.input, { files: ["src/api/orders.js"] });
  assert.deepEqual(requests[1], {
    runId: "run-night-1",
    rules,
    limits: { maxTurns: 100, maxBudgetUsd: 5 },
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

test("чекпоинт не создался — решение принимается, причина записана", async () => {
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

test("recover и redo пока не готовы", async () => {
  const { night } = stand();
  await assert.rejects(night.recover(), /не готово/);
  await assert.rejects(night.redo({ decisionId: "d1", reason: "x", replaceFork: false }), /не готово/);
});
