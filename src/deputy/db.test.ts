import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { Card, Decision } from "../contract.ts";
import { openDb, type Db } from "./db.ts";

const at = (iso: string) => () => new Date(iso);

const card = (id: string, source: string, patch: Partial<Card> = {}): Card => ({
  id, source, question: "Queue?", options: ["Redis", "Postgres"], recommended: "Redis", chosen: "Postgres",
  rejected: ["Redis"], why: "one service too many", category: "service", projectType: "hackathon",
  date: "2026-12-26", active: true, ...patch,
});

const newRun = {
  id: "r1", sprite: "work", task: "build a queue",
  rules: { apiPaths: ["src/api"], schemaPaths: ["migrations"], projectType: "hackathon" },
  limits: { maxTurns: 100, maxBudgetUsd: 5, maxHours: 8 },
};
const newDecision = {
  id: "d1", runId: "r1", toolUseId: "tu1", category: "dependency" as const, tool: "Bash",
  input: { command: "npm i ioredis" },
};
const result = {
  summary: "Add Redis", verdict: { kind: "deny" as const, reason: "not allowed" }, basis: "cards" as const,
  cardIds: ["d-0001"], needsOwner: false,
};

function withDecision(path = ":memory:"): Db {
  const db = openDb(path, at("2026-12-26T10:00:00Z"));
  db.createRun(newRun);
  db.createDecision(newDecision);
  return db;
}

test("a run and a decision are read back exactly as written", () => {
  const db = withDecision();
  const run = db.getRun("r1");
  assert.deepEqual(run?.rules, newRun.rules);
  assert.deepEqual(run?.limits, newRun.limits);
  assert.equal(run?.status, "running");
  assert.equal(run?.startedAt, "2026-12-26T10:00:00.000Z");
  assert.equal(run?.public, false);
  const pending = db.getDecision("d1");
  assert.equal(pending?.status, "pending");
  assert.deepEqual(pending?.input, newDecision.input);
  assert.equal(pending?.verdict, null);
  db.recordResult("d1", result);
  const decided = db.getDecision("d1");
  assert.deepEqual(decided?.verdict, result.verdict);
  assert.deepEqual(decided?.cardIds, result.cardIds);
  assert.equal(decided?.needsOwner, false);
});

test("AC-33: writing the result again is an error, the first result stays intact", () => {
  const db = withDecision();
  db.recordResult("d1", result);
  assert.throws(() => db.recordResult("d1", { verdict: { kind: "allow", reason: "allowed" } }), /verdict/);
  assert.throws(() => db.recordResult("d1", { needsOwner: true, pauseMs: 5 }), /needsOwner/);
  assert.deepEqual(db.getDecision("d1")?.verdict, result.verdict);
  assert.equal(db.getDecision("d1")?.pauseMs, null);
});

test("result fields that are still missing are filled in once each", () => {
  const db = withDecision();
  db.recordResult("d1", { checkpointId: "d1" });
  db.recordResult("d1", result);
  db.recordResult("d1", { pauseMs: 1200 });
  assert.equal(db.getDecision("d1")?.checkpointId, "d1");
  assert.equal(db.getDecision("d1")?.pauseMs, 1200);
  assert.throws(() => db.recordResult("d1", { pauseMs: 1 }), /pauseMs/);
});

test("AC-33: after the result only the status and the owner fields change", () => {
  const db = withDecision();
  db.recordResult("d1", result);
  const before = db.getDecision("d1");
  db.setDecisionStatus("d1", "decided");
  db.setOwnerVerdict("d1", "redo", "use Postgres");
  assert.deepEqual(db.getDecision("d1"), {
    ...before, status: "decided", ownerVerdict: "redo", ownerReason: "use Postgres",
  });
});

test("AC-33, INV-14: the API has no deletion, and the database does not let a decision be deleted or rewritten past the API", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "db-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "deputy.db");
  const db = withDecision(path);
  db.recordResult("d1", result);
  assert.deepEqual(Object.keys(db).filter((name) => /delete|remove|drop|clear/i.test(name)), []);
  const raw = new DatabaseSync(path);
  assert.throws(() => raw.exec("DELETE FROM decisions"), /never deleted/);
  assert.throws(() => raw.exec("UPDATE decisions SET summary = 'x'"), /already recorded/);
  assert.throws(() => raw.exec("UPDATE decisions SET input_json = '{}'"), /already recorded/);
  raw.close();
  db.close();
  const reopened = openDb(path);
  assert.equal(reopened.getDecision("d1")?.summary, result.summary);
  reopened.close();
});

test("last_seq and event processing roll back as a whole", () => {
  const db = withDecision();
  assert.throws(
    () =>
      db.handleEvent("r1", 3, () => {
        db.recordResult("d1", result);
        db.createDecision({ ...newDecision, id: "d2" });
        throw new Error("failure");
      }),
    /failure/,
  );
  assert.equal(db.getRun("r1")?.lastSeq, 0);
  assert.equal(db.getDecision("d1")?.verdict, null);
  assert.equal(db.getDecision("d2"), undefined);
});

test("an event is processed once", () => {
  const db = withDecision();
  let calls = 0;
  assert.equal(db.handleEvent("r1", 3, () => void calls++), true);
  assert.equal(db.handleEvent("r1", 3, () => void calls++), false);
  assert.equal(db.handleEvent("r1", 2, () => void calls++), false);
  assert.equal(calls, 1);
  assert.equal(db.getRun("r1")?.lastSeq, 3);
});

test("an async event handler is an error, last_seq does not move", () => {
  const db = withDecision();
  assert.throws(() => db.handleEvent("r1", 1, async () => {}), /async/);
  assert.equal(db.getRun("r1")?.lastSeq, 0);
});

test("run status: finishedAt is set once, fields not given do not change", () => {
  let now = "2026-12-26T10:00:00Z";
  const db = openDb(":memory:", () => new Date(now));
  db.createRun(newRun);
  db.updateRun("r1", { sessionId: "s1" });
  assert.equal(db.getRun("r1")?.finishedAt, null);
  assert.deepEqual(db.unfinishedRuns().map((r) => r.id), ["r1"]);
  now = "2026-12-26T11:00:00Z";
  db.updateRun("r1", { status: "stopped", stopReason: "budget", costUsd: 4.5 });
  now = "2026-12-26T12:00:00Z";
  db.updateRun("r1", { status: "stopped", public: true });
  const run = db.getRun("r1");
  assert.equal(run?.finishedAt, "2026-12-26T11:00:00.000Z");
  assert.equal(run?.sessionId, "s1");
  assert.equal(run?.stopReason, "budget");
  assert.equal(run?.costUsd, 4.5);
  assert.equal(run?.public, true);
  assert.deepEqual(db.unfinishedRuns(), []);
});

test("database with the old runs schema: the continued column is added, the row is intact, the flag survives reopening", () => {
  const dir = mkdtempSync(join(tmpdir(), "deputy-db-"));
  try {
    const path = join(dir, "db.sqlite");
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE runs (
      id TEXT PRIMARY KEY, sprite TEXT NOT NULL, parent_run_id TEXT REFERENCES runs(id), redo_decision_id TEXT,
      session_id TEXT, task TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
      last_seq INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, app_url TEXT,
      public INTEGER NOT NULL DEFAULT 0, rules_json TEXT NOT NULL, limits_json TEXT NOT NULL, stop_reason TEXT
    )`);
    old.prepare(
      `INSERT INTO runs (id, sprite, task, status, started_at, last_seq, rules_json, limits_json)
        VALUES ('r1', 'work', 'old', 'running', '2026-12-26T10:00:00Z', 7, ?, ?)`,
    ).run(JSON.stringify(newRun.rules), JSON.stringify(newRun.limits));
    old.close();

    const db = openDb(path);
    const run = db.getRun("r1");
    assert.deepEqual([run?.task, run?.lastSeq, run?.continued], ["old", 7, false]);
    db.updateRun("r1", { continued: true });
    db.updateRun("r1", { costUsd: 1 });
    db.close();

    const again = openDb(path);
    assert.equal(again.getRun("r1")?.continued, true);
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a redo is a new run with a link to the source one", () => {
  const db = withDecision();
  db.createRun({ ...newRun, id: "r2", sprite: "fork", parentRunId: "r1", redoDecisionId: "d1" });
  assert.equal(db.getRun("r2")?.parentRunId, "r1");
  assert.equal(db.getRun("r2")?.redoDecisionId, "d1");
  assert.deepEqual(db.listRuns().map((r) => r.id), ["r2", "r1"]);
  assert.deepEqual(db.listDecisions("r2"), []);
  assert.deepEqual(db.listDecisions("r1").map((d) => d.id), ["d1"]);
});

test("an unknown id is an error", () => {
  const db = openDb(":memory:");
  assert.throws(() => db.updateRun("no", { status: "done" }), /no such record/);
  assert.throws(() => db.handleEvent("no", 1, () => {}), /no such record/);
  assert.throws(() => db.recordResult("no", result), /no such record/);
  assert.throws(() => db.setDecisionStatus("no", "held"), /no such record/);
  assert.throws(() => db.setOwnerVerdict("no", "agree"), /no such record/);
  assert.throws(() => db.disableCard("no"), /no such record/);
});

test("import twice: no duplicates, a turned-off card does not turn on", () => {
  const db = openDb(":memory:");
  const cards = [card("d-0001", "session:a:1"), card("d-0002", "session:a:2", { chosen: null })];
  assert.equal(db.addCards(cards), 2);
  db.disableCard("d-0001");
  assert.equal(db.addCards([card("d-0009", "session:a:1", { why: "other" }), cards[1]!]), 0);
  assert.deepEqual(db.listCards(), [{ ...cards[0]!, active: false }, cards[1]]);
  assert.deepEqual(db.activeCards(), [cards[1]]);
});

test("a taken id with a different source is an error, the import rolls back as a whole", () => {
  const db = openDb(":memory:");
  db.addCards([card("d-0001", "session:a:1")]);
  assert.throws(() => db.addCards([card("d-0002", "session:a:2"), card("d-0001", "session:a:3")]));
  assert.deepEqual(db.listCards().map((c) => c.id), ["d-0001"]);
});

test("try_log: counters per address and in total, the saved answer is the last one", () => {
  let now = "2026-12-26T10:00:00Z";
  const db = openDb(":memory:", () => new Date(now));
  const response: Decision = { ...result, summary: "first" };
  db.addTry({ callId: "c1", addressHash: "a", response });
  now = "2026-12-26T12:00:00Z";
  db.addTry({ callId: "c1", addressHash: "b", response: { ...response, summary: "second" } });
  assert.equal(db.countTries(new Date("2026-12-26T00:00:00Z")), 2);
  assert.equal(db.countTries(new Date("2026-12-26T00:00:00Z"), "a"), 1);
  assert.equal(db.countTries(new Date("2026-12-26T11:00:00Z"), "a"), 0);
  assert.equal(db.savedTry("c1")?.summary, "second");
  assert.equal(db.savedTry("c2"), undefined);
});
