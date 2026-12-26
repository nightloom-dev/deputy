import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { RunRequestSchema, type RunRequest } from "../../src/contract.ts";
import { drive } from "./drive.ts";

type Event = Record<string, unknown> & { type: string };

/** Поддельный runner: k-й POST /run дописывает k-ю порцию событий, GET /events отдаёт их и держит соединение. */
async function runner(t: TestContext, segments: Event[][], { dropAfter = Infinity, status = 202 } = {}) {
  const log: (Event & { seq: number })[] = [];
  const requests: RunRequest[] = [];
  const afters: number[] = [];
  const streams = new Set<() => void>();
  const add = (runId: string, event: Event) =>
    log.push({ ...event, seq: log.length + 1, ts: "2026-12-26T00:00:00Z", runId });
  add("old", { type: "done", result: "чужой запуск", costUsd: 9, turns: 1 });

  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://runner");
    if (request.method === "POST" && url.pathname === "/run") {
      let body = "";
      for await (const chunk of request) body += chunk;
      const run = RunRequestSchema.parse(JSON.parse(body));
      requests.push(run);
      response.writeHead(status).end();
      for (const event of segments[requests.length - 1] ?? []) add(run.runId, event);
      streams.forEach((send) => send());
      return;
    }
    let sent = Number(url.searchParams.get("after"));
    afters.push(sent);
    response.writeHead(200);
    const send = () => {
      for (const event of log.slice(sent)) {
        response.write("\n" + JSON.stringify(event) + "\n");
        sent = event.seq;
        if (sent === dropAfter) {
          dropAfter = Infinity;
          streams.delete(send);
          response.end('{"обрыв');
          return;
        }
      }
    };
    streams.add(send);
    response.on("close", () => streams.delete(send));
    send();
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  const lines: string[] = [];
  const deps = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    runId: "r-1",
    print: (line: string) => lines.push(line),
    retryMs: 0,
  };
  return { deps, requests, afters, lines };
}

const deferred = (toolUseId: string, command: string): Event => ({
  type: "deferred", sessionId: "s-1", toolUseId, tool: "Bash", input: { command }, category: "dependency",
  costUsd: 0.1, turns: 2,
});
const done: Event = { type: "done", result: "готово", costUsd: 0.2, turns: 3 };

test("запрет Redis, продолжение, конец", async (t) => {
  const fake = await runner(t, [
    [{ type: "started", sessionId: "s-1" }, deferred("t1", "npm i Redis")],
    [deferred("t2", "npm i pg")],
    [done],
  ]);
  assert.equal(await drive("добавь очередь", fake.deps), 0);
  assert.deepEqual(
    fake.requests.map((run) => (run.mode === "resume" ? [run.sessionId, run.toolUseId, run.verdict.kind] : run.mode === "start" && run.prompt)),
    ["добавь очередь", ["s-1", "t1", "deny"], ["s-1", "t2", "allow"]],
  );
  assert.ok(fake.requests.every((run) => run.runId === "r-1"));
  assert.ok(!fake.lines.join("\n").includes("чужой запуск"));
  assert.equal(fake.lines.at(-1), "done: расход всех отрезков $0.4000");
});

test("обрыв потока: переподключение с последнего номера, ответ один раз", async (t) => {
  const fake = await runner(t, [[deferred("t1", "npm i redis")], [{ type: "progress", text: "делаю" }, done]], {
    dropAfter: 3,
  });
  assert.equal(await drive("задача", fake.deps), 0);
  assert.deepEqual(fake.afters, [0, 3]);
  assert.equal(fake.requests.length, 2);
});

test("stopped и error — код выхода 1", async (t) => {
  for (const last of [
    { type: "stopped", reason: "budget", costUsd: 1, turns: 9 },
    { type: "error", message: "упал" },
  ]) {
    const fake = await runner(t, [[last]]);
    assert.equal(await drive("задача", fake.deps), 1, last.type);
  }
});

test("событие не по схеме — сразу ошибка со строкой, без переподключения", async (t) => {
  const fake = await runner(t, [[{ type: "deferred" }]]);
  await assert.rejects(drive("задача", fake.deps), /не по контракту: .*"type":"deferred"/);
  assert.deepEqual(fake.afters, [0]);
});

test("POST /run не 202 — ошибка со статусом", async (t) => {
  const fake = await runner(t, [], { status: 409 });
  await assert.rejects(drive("задача", fake.deps), /409/);
});
