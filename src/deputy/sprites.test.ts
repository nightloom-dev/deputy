import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test, type TestContext } from "node:test";
import { makeSprites, platformCall, PlatformError } from "./sprites.ts";
import type { PlatformAction } from "./sprites.ts";

const busy = [
  [409, "fork_source_busy"],
  [429, "rate_limited"],
  [503, "storage_busy"],
] as const;

/** The platform returns errors in turn, then success; pauses are only recorded. */
function fake(...errors: Error[]) {
  const calls: PlatformAction[] = [];
  const pauses: number[] = [];
  const sprites = makeSprites(
    async (action) => {
      calls.push(action);
      const error = errors.shift();
      if (error) throw error;
    },
    async (ms) => void pauses.push(ms),
  );
  return { sprites, calls, pauses };
}

const times = (n: number, status: number, code: string) => Array.from({ length: n }, () => new PlatformError(status, code));

test("actions go to the platform with their arguments, without pauses", async () => {
  const { sprites, calls, pauses } = fake();
  await sprites.checkpoint("work", "d1");
  await sprites.fork("work", "d1", "redo-d1");
  await sprites.destroy("redo-d1");
  assert.deepEqual(calls, [
    { action: "checkpoint", sprite: "work", id: "d1" },
    { action: "fork", sprite: "work", checkpointId: "d1", name: "redo-d1" },
    { action: "destroy", sprite: "redo-d1" },
  ]);
  assert.deepEqual(pauses, []);
});

for (const [status, code] of busy) {
  test(`AC-24: ${status} ${code} is retried with a pause, the fifth retry passes`, async () => {
    const { sprites, calls, pauses } = fake(...times(5, status, code));
    await sprites.checkpoint("work", "d1");
    assert.equal(calls.length, 6);
    assert.deepEqual(pauses, [1000, 2000, 4000, 8000, 16000]);
  });

  test(`AC-24: ${status} ${code} after five retries: refusal with a reason`, async () => {
    const { sprites, calls, pauses } = fake(...times(6, status, code));
    await assert.rejects(sprites.checkpoint("work", "d1"), {
      message: `checkpoint work: ${status} ${code}, 5 retries did not help`,
    });
    assert.equal(calls.length, 6);
    assert.equal(pauses.length, 5);
  });
}

test("AC-24: a retry does not go out before the pause", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const call = mock.fn(async () => {
    if (call.mock.callCount() === 0) throw new PlatformError(503, "storage_busy");
  });
  const sprites = makeSprites(call, (ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const done = sprites.fork("work", "d1", "redo-d1");
  const settle = () => new Promise(setImmediate);
  await settle();
  t.mock.timers.tick(999);
  await settle();
  assert.equal(call.mock.callCount(), 1);
  t.mock.timers.tick(1);
  await done;
  assert.equal(call.mock.callCount(), 2);
});

for (const error of [
  new PlatformError(409, "conflict"),
  new PlatformError(503, "unavailable"),
  new PlatformError(500, "internal"),
  new PlatformError(403, "forbidden"),
  new PlatformError(404, "not_found"),
  new Error("connection lost"),
]) {
  test(`any other error goes straight up: ${error.message}`, async () => {
    const { sprites, calls, pauses } = fake(error);
    await assert.rejects(sprites.checkpoint("work", "d1"), (thrown) => thrown === error);
    assert.equal(calls.length, 1);
    assert.deepEqual(pauses, []);
  });
}

test("“this ID already exists” on a checkpoint is success, after a retry too", async () => {
  const { sprites, calls } = fake(new PlatformError(429, "rate_limited"), new PlatformError(409, "checkpoint_already_exists"));
  await sprites.checkpoint("work", "d1");
  assert.equal(calls.length, 2);
});

test("“this ID already exists” on a fork is an error", async () => {
  const { sprites } = fake(new PlatformError(409, "checkpoint_already_exists"));
  await assert.rejects(sprites.fork("work", "d1", "redo-d1"), PlatformError);
});

test("destroy rejects work and deputy without calling the platform", async () => {
  const { sprites, calls } = fake();
  for (const name of ["work", "deputy"]) {
    await assert.rejects(sprites.destroy(name), /only forks/);
  }
  assert.deepEqual(calls, []);
});

function socketPath(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "sprites-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "api.sock");
}

async function serve(t: TestContext, listener: RequestListener): Promise<string> {
  const path = socketPath(t);
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(path, resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return path;
}

/** Platform on a unix socket: answers in turn, requests are recorded; pauses are instant. */
async function platform(t: TestContext, ...answers: [number, unknown][]) {
  const requests: string[] = [];
  const path = await serve(t, async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(`${req.method} ${req.url} ${body}`.trim());
    const [status, answer] = answers.shift() ?? [500, ""];
    res.writeHead(status).end(typeof answer === "string" ? answer : JSON.stringify(answer));
  });
  return { sprites: makeSprites(platformCall(path), async () => {}), requests };
}

const refusal = (code: string) => ({
  error: { code, message: "org acme-secret", details: { org: "acme-secret" }, request_id: "r1" },
});

test("socket: method, path and body of the three actions, 200 is success, the Sprite name is encoded", async (t) => {
  const { sprites, requests } = await platform(
    t,
    [200, { id: "d1", checkpoint_id: "c1", drives: [] }],
    [200, { sprite: { name: "redo-d1" } }],
    [200, { status: "deleting" }],
  );
  await sprites.checkpoint("work", "d1");
  await sprites.fork("work", "d1", "redo-d1");
  await sprites.destroy("redo/d 1");
  assert.deepEqual(requests, [
    'POST /v1/sprites/work/control/checkpoint {"id":"d1"}',
    'POST /v1/sprites/work/control/fork {"id":"d1","new_sprite_name":"redo-d1"}',
    "POST /v1/sprites/redo%2Fd%201/control/destroy",
  ]);
});

test("socket: a repeated checkpoint with 409 checkpoint_already_exists is success", async (t) => {
  const { sprites, requests } = await platform(
    t,
    [503, refusal("storage_busy")],
    [409, refusal("checkpoint_already_exists")],
  );
  await sprites.checkpoint("work", "d1");
  assert.equal(requests.length, 2);
});

for (const [name, status, answer, code, message] of [
  ["404", 404, refusal("checkpoint_not_found"), "checkpoint_not_found", "404 checkpoint_not_found"],
  [
    "402", 402, refusal("free_plan_limit"), "free_plan_limit",
    "the free plan allows at most three Sprites: delete one or retry in a minute",
  ],
  ["not JSON", 502, "<html>acme-secret</html>", "unknown", "502 unknown"],
  ["no code", 500, { error: { message: "org acme-secret" } }, "unknown", "500 unknown"],
  ["null", 500, "null", "unknown", "500 unknown"],
] as const) {
  test(`socket: refusal (${name}): PlatformError without retries and without the platform text`, async (t) => {
    const { sprites, requests } = await platform(t, [status, answer]);
    await assert.rejects(sprites.fork("work", "d1", "redo-d1"), { name: "Error", status, code, message });
    assert.equal(requests.length, 1);
  });
}

test("socket: no socket is a connection error, not PlatformError", async (t) => {
  await assert.rejects(platformCall(socketPath(t))({ action: "destroy", sprite: "redo-d1" }), { code: "ENOENT" });
});

test("socket: with no answer the request is cut after 60 s", async (t) => {
  let received = () => {};
  const asked = new Promise<void>((resolve) => (received = resolve));
  const path = await serve(t, () => received());
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let failure: Error | undefined;
  const call = platformCall(path)({ action: "destroy", sprite: "redo-d1" }).catch((error: Error) => void (failure = error));
  await asked;
  t.mock.timers.tick(59_999);
  await new Promise(setImmediate);
  assert.equal(failure, undefined);
  t.mock.timers.tick(1);
  await call;
  assert.match(String(failure), /did not answer in 60 s/);
});
