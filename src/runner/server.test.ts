import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { RunRequest } from "../contract.ts";
import { createRunnerServer, type Launch, type NewEvent } from "./server.ts";

type Run = { request: RunRequest; emit: (event: NewEvent) => void; signal: AbortSignal; end: (error?: Error) => void };

function eventsFile(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "runner-"));
  t.after(() => rmSync(dir, { recursive: true }));
  return join(dir, "data", "events.jsonl");
}

/** Сервер с поддельным запуском: тест сам отдаёт события и заканчивает отрезок. */
async function serve(t: TestContext, file = eventsFile(t)) {
  const runs: Run[] = [];
  const launch: Launch = (request, emit, signal) =>
    new Promise((resolve, reject) => {
      runs.push({ request, emit, signal, end: (error) => (error ? reject(error) : resolve()) });
    });
  const server = createRunnerServer({ eventsFile: file, launch });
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
  /** Поток /events построчно; пустая строка — keepalive. */
  const open = async (after: number) => {
    const response = await fetch(`${base}/events?after=${after}`);
    assert.equal(response.status, 200);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    return async () => {
      while (!buffer.includes("\n")) {
        const { value, done } = await reader.read();
        assert.ok(!done, "поток закрылся");
        buffer += value;
      }
      const line = buffer.slice(0, buffer.indexOf("\n"));
      buffer = buffer.slice(line.length + 1);
      return line && (JSON.parse(line) as { seq: number; type: string; runId: string; message?: string });
    };
  };
  return { base, post, state, open, runs, file };
}

const rules = { apiPaths: [], schemaPaths: [], projectType: "хакатон" };
const limits = { maxTurns: 10, maxBudgetUsd: 1 };
const start = { runId: "r1", rules, limits, mode: "start", prompt: "добавь Redis" };
const resume = { runId: "r1", rules, limits, mode: "resume", sessionId: "s1", toolUseId: "t1", verdict: { kind: "allow", reason: "" } };
const spent = { costUsd: 0.1, turns: 2 };
const deferred: NewEvent = { type: "deferred", sessionId: "s1", toolUseId: "t1", tool: "Bash", input: {}, category: "dependency", ...spent };

test("POST /run: 202, при идущем запуске 409, /state показывает запуск", async (t) => {
  const { post, state, runs } = await serve(t);
  assert.deepEqual(await state(), { status: "idle", runId: null, sessionId: null, lastSeq: 0 });
  assert.equal(await post("/run", start), 202);
  assert.deepEqual(runs[0]!.request, start);
  assert.deepEqual(await state(), { status: "running", runId: "r1", sessionId: null, lastSeq: 0 });
  assert.equal(await post("/run", { ...start, runId: "r2" }), 409);
  assert.equal(runs.length, 1);
  runs[0]!.emit({ type: "started", sessionId: "s1" });
  assert.deepEqual(await state(), { status: "running", runId: "r1", sessionId: "s1", lastSeq: 1 });
});

test("тело не по схеме — 400, неизвестный маршрут — 404, кривой after — 400", async (t) => {
  const { base, post, runs } = await serve(t);
  for (const body of ["не json", {}, { ...start, prompt: "" }, { ...resume, verdict: { kind: "да" } }])
    assert.equal(await post("/run", body), 400);
  assert.equal(runs.length, 0);
  assert.equal(await post("/nope"), 404);
  for (const after of ["-1", "x", "1.5"]) assert.equal((await fetch(`${base}/events?after=${after}`)).status, 400);
});

test("/events: пустая строка сразу и каждые 15 секунд, события после N — старые и новые", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.parse("2026-12-26T00:00:00Z") });
  const { post, open, runs, file } = await serve(t);
  await post("/run", start);
  runs[0]!.emit({ type: "started", sessionId: "s1" });
  runs[0]!.emit({ type: "progress", text: "a" });

  const next = await open(1);
  assert.equal(await next(), "");
  assert.deepEqual(await next(), { seq: 2, ts: "2026-12-26T00:00:00.000Z", runId: "r1", type: "progress", text: "a" });

  t.mock.timers.tick(14_999);
  runs[0]!.emit({ type: "progress", text: "b" });
  assert.equal((await next() as { seq: number }).seq, 3); // до 15 секунд пустой строки нет
  t.mock.timers.tick(1);
  assert.equal(await next(), "");
  t.mock.timers.tick(15_000);
  assert.equal(await next(), "");

  const lines = readFileSync(file, "utf8").trim().split("\n").map((line) => (JSON.parse(line) as { seq: number }).seq);
  assert.deepEqual(lines, [1, 2, 3]);
});

test("/stop: без запуска 409, во время запуска 202 и сигнал, после stopped снова 409", async (t) => {
  const { post, state, runs } = await serve(t);
  assert.equal(await post("/stop"), 409);
  await post("/run", start);
  assert.equal(await post("/stop"), 202);
  assert.equal(runs[0]!.signal.aborted, true);
  runs[0]!.emit({ type: "stopped", reason: "request", ...spent });
  assert.deepEqual(await state(), { status: "stopped", runId: "r1", sessionId: null, lastSeq: 1 });
  assert.equal(await post("/stop"), 409);
});

test("после deferred resume — 202, старый отрезок больше не пишет", async (t) => {
  const { post, state, runs } = await serve(t);
  await post("/run", start);
  runs[0]!.emit(deferred);
  assert.deepEqual(await state(), { status: "deferred", runId: "r1", sessionId: "s1", lastSeq: 1 });
  assert.equal(await post("/run", resume), 202); // первый launch ещё не вернулся
  runs[0]!.emit({ type: "progress", text: "поздно" });
  runs[0]!.end();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await state(), { status: "running", runId: "r1", sessionId: "s1", lastSeq: 1 });
});

test("запуск упал или кончился без итога — событие error, следующий запуск принят", async (t) => {
  const { post, open, runs } = await serve(t);
  const next = await open(0);
  await next();
  await post("/run", start);
  runs[0]!.end(new Error("SDK упал"));
  assert.equal((await next() as { message: string }).message, "SDK упал");
  assert.equal(await post("/run", start), 202);
  runs[1]!.end();
  assert.equal((await next() as { message: string }).message, "запуск закончился без итога");
});

test("после перезапуска состояние из файла и seq продолжается", async (t) => {
  const first = await serve(t);
  await first.post("/run", start);
  first.runs[0]!.emit({ type: "started", sessionId: "s1" });
  first.runs[0]!.emit(deferred);

  const second = await serve(t, first.file);
  assert.deepEqual(await second.state(), { status: "deferred", runId: "r1", sessionId: "s1", lastSeq: 2 });
  assert.equal(await second.post("/run", resume), 202);
  second.runs[0]!.emit({ type: "done", result: "готово", ...spent });
  const next = await second.open(1);
  await next();
  assert.equal((await next() as { seq: number }).seq, 2);
  assert.equal((await next() as { seq: number }).seq, 3);
});

test("перезапуск посреди запуска: оборванная строка пропущена, дописан error", async (t) => {
  t.mock.method(console, "error", () => {});
  const first = await serve(t);
  await first.post("/run", start);
  first.runs[0]!.emit({ type: "started", sessionId: "s1" });
  appendFileSync(first.file, '{"seq":2,"ty');

  const second = await serve(t, first.file);
  assert.deepEqual(await second.state(), { status: "error", runId: "r1", sessionId: "s1", lastSeq: 2 });
  const third = await serve(t, first.file);
  assert.deepEqual(await third.state(), await second.state());
});
