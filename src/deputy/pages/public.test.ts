import assert from "node:assert/strict";
import { test } from "node:test";
import { homePage } from "./public.ts";
import type { Report } from "./report.ts";

test("home page: links to the code and dates the example by its own night", () => {
  const night = {
    run: { id: "r1", status: "done", startedAt: "2026-12-30T12:00:00Z", costUsd: 1 },
    decisions: [{
      id: "d1", status: "decided", input: { command: "npm i ioredis" }, summary: "Add Redis",
      verdict: { kind: "deny", reason: "no" }, cardIds: ["c1"], createdAt: "2026-12-30T12:05:00Z",
    }],
    cards: [],
  } as unknown as Report;
  const page = homePage([night]);
  assert.match(page, /href="https:\/\/github\.com\/nightloom-dev\/deputy"/);
  assert.match(page, /One decision, night of 2026-12-30/);
  assert.doesNotMatch(homePage([]), /One decision/);
});
