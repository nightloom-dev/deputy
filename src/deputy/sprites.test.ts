import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { makeSprites, PlatformError } from "./sprites.ts";
import type { PlatformAction } from "./sprites.ts";

const busy = [
  [409, "fork_source_busy"],
  [429, "rate_limited"],
  [503, "storage_busy"],
] as const;

/** Платформа отдаёт ошибки по очереди, потом успех; паузы только записываются. */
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

test("действия уходят в платформу со своими аргументами, без пауз", async () => {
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
  test(`AC-24: ${status} ${code} повторяется с паузой, пятый повтор проходит`, async () => {
    const { sprites, calls, pauses } = fake(...times(5, status, code));
    await sprites.checkpoint("work", "d1");
    assert.equal(calls.length, 6);
    assert.deepEqual(pauses, [1000, 2000, 4000, 8000, 16000]);
  });

  test(`AC-24: ${status} ${code} после пяти повторов — отказ с причиной`, async () => {
    const { sprites, calls, pauses } = fake(...times(6, status, code));
    await assert.rejects(sprites.checkpoint("work", "d1"), {
      message: `checkpoint work: ${status} ${code}, не помогли 5 повторов`,
    });
    assert.equal(calls.length, 6);
    assert.equal(pauses.length, 5);
  });
}

test("AC-24: повтор не уходит раньше паузы", async (t) => {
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
  new Error("обрыв связи"),
]) {
  test(`прочая ошибка сразу наверх: ${error.message}`, async () => {
    const { sprites, calls, pauses } = fake(error);
    await assert.rejects(sprites.checkpoint("work", "d1"), (thrown) => thrown === error);
    assert.equal(calls.length, 1);
    assert.deepEqual(pauses, []);
  });
}

test("«такой ID уже есть» на чекпоинте — успех, в том числе после повтора", async () => {
  const { sprites, calls } = fake(new PlatformError(429, "rate_limited"), new PlatformError(409, "checkpoint_exists"));
  await sprites.checkpoint("work", "d1");
  assert.equal(calls.length, 2);
});

test("«такой ID уже есть» на форке — ошибка", async () => {
  const { sprites } = fake(new PlatformError(409, "checkpoint_exists"));
  await assert.rejects(sprites.fork("work", "d1", "redo-d1"), PlatformError);
});

test("destroy отвергает work и deputy, не вызывая платформу", async () => {
  const { sprites, calls } = fake();
  for (const name of ["work", "deputy"]) {
    await assert.rejects(sprites.destroy(name), /только форки/);
  }
  assert.deepEqual(calls, []);
});
