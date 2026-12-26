import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { RunRequestSchema, RunnerEventSchema } from "./contract.ts";

const events = readFileSync(new URL("../fixtures/night.jsonl", import.meta.url), "utf8")
  .trim().split("\n").map((line) => RunnerEventSchema.parse(JSON.parse(line)));

test("fixtures/night.jsonl: номера подряд, есть все события успешной ночи", () => {
  assert.deepEqual(events.map((e) => e.seq), events.map((_, i) => i + 1));
  assert.deepEqual(
    [...new Set(events.map((e) => e.type))].sort(),
    ["deferred", "done", "drift", "error", "held", "progress", "slipped", "started"],
  );
});

test("в придуманной ночи не меньше пяти решений, toolUseId не повторяются", () => {
  const ids = events.flatMap((e) => (e.type === "deferred" ? [e.toolUseId] : []));
  assert.ok(ids.length >= 5);
  assert.equal(new Set(ids).size, ids.length);
});

test("resume без toolUseId не проходит", () => {
  const base = {
    runId: "r1", rules: { apiPaths: [], schemaPaths: [], projectType: "хакатон" },
    limits: { maxTurns: 10, maxBudgetUsd: 1 }, mode: "resume", sessionId: "s1",
    verdict: { kind: "allow", reason: "" },
  };
  assert.equal(RunRequestSchema.safeParse(base).success, false);
  assert.equal(RunRequestSchema.safeParse({ ...base, toolUseId: "t1" }).success, true);
});

test("continue: нужен sessionId, без toolUseId и решения", () => {
  const base = {
    runId: "r1", rules: { apiPaths: [], schemaPaths: [], projectType: "хакатон" },
    limits: { maxTurns: 10, maxBudgetUsd: 1 }, mode: "continue",
  };
  assert.equal(RunRequestSchema.safeParse(base).success, false);
  assert.equal(RunRequestSchema.safeParse({ ...base, sessionId: "s1" }).success, true);
});
