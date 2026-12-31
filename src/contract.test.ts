import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { RunRequestSchema, RunnerEventSchema } from "./contract.ts";

const events = readFileSync(new URL("../fixtures/night.jsonl", import.meta.url), "utf8")
  .trim().split("\n").map((line) => RunnerEventSchema.parse(JSON.parse(line)));

test("fixtures/night.jsonl: sequence numbers are consecutive, all events of a successful night are present", () => {
  assert.deepEqual(events.map((e) => e.seq), events.map((_, i) => i + 1));
  assert.deepEqual(
    [...new Set(events.map((e) => e.type))].sort(),
    ["deferred", "done", "drift", "error", "held", "progress", "slipped", "started"],
  );
});

test("the made-up night has at least five decisions, toolUseId values do not repeat", () => {
  const ids = events.flatMap((e) => (e.type === "deferred" ? [e.toolUseId] : []));
  assert.ok(ids.length >= 5);
  assert.equal(new Set(ids).size, ids.length);
});

test("resume without toolUseId does not pass", () => {
  const base = {
    runId: "r1", rules: { apiPaths: [], schemaPaths: [], projectType: "hackathon" },
    limits: { maxTurns: 10, maxBudgetUsd: 1 }, mode: "resume", sessionId: "s1",
    verdict: { kind: "allow", reason: "" },
  };
  assert.equal(RunRequestSchema.safeParse(base).success, false);
  assert.equal(RunRequestSchema.safeParse({ ...base, toolUseId: "t1" }).success, true);
});

test("continue: needs sessionId, without toolUseId and without a decision", () => {
  const base = {
    runId: "r1", rules: { apiPaths: [], schemaPaths: [], projectType: "hackathon" },
    limits: { maxTurns: 10, maxBudgetUsd: 1 }, mode: "continue",
  };
  assert.equal(RunRequestSchema.safeParse(base).success, false);
  assert.equal(RunRequestSchema.safeParse({ ...base, sessionId: "s1" }).success, true);
});
