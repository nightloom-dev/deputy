// SQLite on deputy: cards, runs, the decision log, /try counters. docs/architecture/contracts/db.md.
// Decisions are not deleted; result fields are written once, from empty (A-22): the triggers enforce this too.
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { z } from "zod";
import {
  CardSchema, CategorySchema, DecisionSchema, NightLimitsSchema, RulesSchema, VerdictSchema,
  type Card, type Category, type Decision, type NightLimits, type Rules, type Verdict,
} from "../contract.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY, question TEXT NOT NULL, options TEXT NOT NULL, recommended TEXT, chosen TEXT,
  rejected TEXT NOT NULL, why TEXT NOT NULL, category TEXT NOT NULL, project_type TEXT NOT NULL,
  source TEXT NOT NULL UNIQUE, date TEXT NOT NULL, active INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, sprite TEXT NOT NULL, parent_run_id TEXT REFERENCES runs(id), redo_decision_id TEXT,
  session_id TEXT, task TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
  last_seq INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, app_url TEXT,
  public INTEGER NOT NULL DEFAULT 0, rules_json TEXT NOT NULL, limits_json TEXT NOT NULL, stop_reason TEXT,
  continued INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS decisions (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), tool_use_id TEXT, category TEXT NOT NULL,
  tool TEXT NOT NULL, input_json TEXT NOT NULL, summary TEXT, status TEXT NOT NULL, verdict_json TEXT,
  basis TEXT, card_ids TEXT, needs_owner INTEGER, checkpoint_id TEXT, pause_ms INTEGER,
  created_at TEXT NOT NULL, owner_verdict TEXT, owner_reason TEXT, checkpoint_error TEXT
);
CREATE TABLE IF NOT EXISTS try_log (
  id INTEGER PRIMARY KEY, call_id TEXT NOT NULL, address_hash TEXT NOT NULL, created_at TEXT NOT NULL,
  response_json TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS decisions_no_delete BEFORE DELETE ON decisions
BEGIN SELECT RAISE(ABORT, 'decisions are never deleted'); END;
CREATE TRIGGER IF NOT EXISTS decisions_no_rewrite BEFORE UPDATE ON decisions
WHEN NEW.id IS NOT OLD.id OR NEW.run_id IS NOT OLD.run_id OR NEW.tool_use_id IS NOT OLD.tool_use_id
  OR NEW.category IS NOT OLD.category OR NEW.tool IS NOT OLD.tool OR NEW.input_json IS NOT OLD.input_json
  OR NEW.created_at IS NOT OLD.created_at
  OR (OLD.summary IS NOT NULL AND NEW.summary IS NOT OLD.summary)
  OR (OLD.verdict_json IS NOT NULL AND NEW.verdict_json IS NOT OLD.verdict_json)
  OR (OLD.basis IS NOT NULL AND NEW.basis IS NOT OLD.basis)
  OR (OLD.card_ids IS NOT NULL AND NEW.card_ids IS NOT OLD.card_ids)
  OR (OLD.needs_owner IS NOT NULL AND NEW.needs_owner IS NOT OLD.needs_owner)
  OR (OLD.checkpoint_id IS NOT NULL AND NEW.checkpoint_id IS NOT OLD.checkpoint_id)
  OR (OLD.checkpoint_error IS NOT NULL AND NEW.checkpoint_error IS NOT OLD.checkpoint_error)
  OR (OLD.pause_ms IS NOT NULL AND NEW.pause_ms IS NOT OLD.pause_ms)
BEGIN SELECT RAISE(ABORT, 'the decision outcome is already recorded'); END;
`;

const json = <T extends z.ZodType>(schema: T) =>
  z.string().transform((text) => JSON.parse(text) as unknown).pipe(schema);
const flag = z.number().transform(Boolean);

const CardRow = CardSchema.extend({
  options: json(CardSchema.shape.options),
  rejected: json(CardSchema.shape.rejected),
  active: flag,
});

const RunStatusSchema = z.enum(["running", "done", "failed", "stopped"]);
const RunRow = z.object({
  id: z.string(),
  sprite: z.string(),
  parentRunId: z.string().nullable(),
  redoDecisionId: z.string().nullable(),
  sessionId: z.string().nullable(),
  task: z.string(),
  status: RunStatusSchema,
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  lastSeq: z.number(),
  costUsd: z.number(),
  appUrl: z.string().nullable(),
  public: flag,
  rulesJson: json(RulesSchema),
  limitsJson: json(NightLimitsSchema),
  stopReason: z.string().nullable(),
  continued: flag,
}).transform(({ rulesJson, limitsJson, ...run }) => ({ ...run, rules: rulesJson, limits: limitsJson }));
export type Run = z.output<typeof RunRow>;

const DecisionStatusSchema = z.enum(["pending", "decided", "held", "slipped"]);
type DecisionStatus = z.infer<typeof DecisionStatusSchema>;
const OwnerVerdictSchema = z.enum(["agree", "redo"]);
const DecisionRow = z.object({
  id: z.string(),
  runId: z.string(),
  toolUseId: z.string().nullable(),
  category: CategorySchema,
  tool: z.string(),
  inputJson: json(z.unknown()),
  summary: z.string().nullable(),
  status: DecisionStatusSchema,
  verdictJson: json(VerdictSchema).nullable(),
  basis: DecisionSchema.shape.basis.nullable(),
  cardIds: json(DecisionSchema.shape.cardIds).nullable(),
  needsOwner: flag.nullable(),
  checkpointId: z.string().nullable(),
  checkpointError: z.string().nullable(),
  pauseMs: z.number().nullable(),
  createdAt: z.string(),
  ownerVerdict: OwnerVerdictSchema.nullable(),
  ownerReason: z.string().nullable(),
}).transform(({ inputJson, verdictJson, ...row }) => ({ ...row, input: inputJson, verdict: verdictJson }));
export type DecisionRecord = z.output<typeof DecisionRow>;

export type NewRun = {
  id: string; sprite: string; task: string; rules: Rules; limits: NightLimits;
  parentRunId?: string; redoDecisionId?: string;
};
/** A field that is not given does not change. */
export type RunPatch = {
  status?: Run["status"]; sessionId?: string; costUsd?: number; appUrl?: string; public?: boolean;
  stopReason?: string;
  continued?: true; // is never cleared back (ADR-0019)
};
export type NewDecision = {
  id: string; runId: string; toolUseId?: string; category: Category; tool: string; input: unknown;
  status?: DecisionStatus; // pending by default; held and slipped have no toolUseId (A-51)
};
/** Result fields: each is written once. */
export type DecisionResult = {
  summary?: string; verdict?: Verdict; basis?: Decision["basis"]; cardIds?: string[]; needsOwner?: boolean;
  checkpointId?: string; checkpointError?: string; pauseMs?: number;
};

const camel = (row: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key.replace(/_(\w)/g, (_, c: string) => c.toUpperCase()), value]),
  );
const toJson = (value: unknown) => (value === undefined ? null : JSON.stringify(value));
const toFlag = (value: boolean | undefined) => (value === undefined ? null : Number(value));

export type Db = ReturnType<typeof openDb>;

/** The id is already taken by a card with a different source. */
export class CardIdTaken extends Error {
  constructor(id: string) {
    super(`card id is already taken: ${id}`);
  }
}

/** path: the database file or ":memory:". */
export function openDb(path: string, now: () => Date = () => new Date()) {
  const sql = new DatabaseSync(path);
  sql.exec("PRAGMA journal_mode = WAL");
  sql.exec(SCHEMA);
  // a database created earlier has no column: CREATE TABLE IF NOT EXISTS does not add it (ADR-0019)
  if (!sql.prepare("SELECT 1 FROM pragma_table_info('runs') WHERE name = 'continued'").get()) {
    sql.exec("ALTER TABLE runs ADD COLUMN continued INTEGER NOT NULL DEFAULT 0");
  }

  const run = (query: string, ...params: SQLInputValue[]) => sql.prepare(query).run(...params);
  const all = <T extends z.ZodType>(schema: T, query: string, ...params: SQLInputValue[]): z.output<T>[] =>
    sql.prepare(query).all(...params).map((row) => schema.parse(camel(row)));
  const time = () => now().toISOString();
  const mustChange = (changes: number | bigint, what: string) => {
    if (!changes) throw new Error(`no such record: ${what}`);
  };

  /** All or nothing; nested calls are allowed. work is synchronous: otherwise a write escapes the transaction. */
  function transaction<T>(work: () => T): T {
    sql.exec("SAVEPOINT tx");
    try {
      const result = work();
      if (result instanceof Promise) throw new Error("async is not allowed inside a transaction");
      sql.exec("RELEASE tx");
      return result;
    } catch (error) {
      sql.exec("ROLLBACK TO tx; RELEASE tx");
      throw error;
    }
  }

  const getRun = (id: string): Run | undefined => all(RunRow, "SELECT * FROM runs WHERE id = ?", id)[0];
  const getDecision = (id: string): DecisionRecord | undefined =>
    all(DecisionRow, "SELECT * FROM decisions WHERE id = ?", id)[0];

  return {
    close: () => sql.close(),

    /** Import by source: a known card is not changed and not turned on again. Returns the number of new ones. */
    addCards: (cards: Card[]): number =>
      transaction(() => {
        let added = 0;
        for (const c of cards) {
          if (sql.prepare("SELECT 1 FROM cards WHERE source = ?").get(c.source)) continue;
          if (sql.prepare("SELECT 1 FROM cards WHERE id = ?").get(c.id)) throw new CardIdTaken(c.id);
          run(
            `INSERT INTO cards (id, question, options, recommended, chosen, rejected, why, category,
              project_type, source, date, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            c.id, c.question, JSON.stringify(c.options), c.recommended, c.chosen, JSON.stringify(c.rejected),
            c.why, c.category, c.projectType, c.source, c.date, Number(c.active),
          );
          added++;
        }
        return added;
      }),
    disableCard: (id: string) => mustChange(run("UPDATE cards SET active = 0 WHERE id = ?", id).changes, id),
    listCards: (): Card[] => all(CardRow, "SELECT * FROM cards ORDER BY date, id"),
    activeCards: (): Card[] => all(CardRow, "SELECT * FROM cards WHERE active = 1 ORDER BY date, id"),

    createRun: (r: NewRun) => {
      run(
        `INSERT INTO runs (id, sprite, parent_run_id, redo_decision_id, task, status, started_at, rules_json,
          limits_json) VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?)`,
        r.id, r.sprite, r.parentRunId ?? null, r.redoDecisionId ?? null, r.task, time(),
        JSON.stringify(r.rules), JSON.stringify(r.limits),
      );
    },
    getRun,
    /** Newest first. */
    listRuns: (): Run[] => all(RunRow, "SELECT * FROM runs ORDER BY started_at DESC, rowid DESC"),
    /** Unfinished ones: night.recover() picks them up. */
    unfinishedRuns: (): Run[] => all(RunRow, "SELECT * FROM runs WHERE status = 'running' ORDER BY rowid"),
    /** finishedAt is set on the first transition out of running. */
    updateRun: (id: string, patch: RunPatch) => {
      const finished = patch.status && patch.status !== "running" ? time() : null;
      const { changes } = run(
        `UPDATE runs SET status = COALESCE(?, status), session_id = COALESCE(?, session_id),
          cost_usd = COALESCE(?, cost_usd), app_url = COALESCE(?, app_url), public = COALESCE(?, public),
          stop_reason = COALESCE(?, stop_reason), continued = COALESCE(?, continued), finished_at = COALESCE(finished_at, ?) WHERE id = ?`,
        patch.status ?? null, patch.sessionId ?? null, patch.costUsd ?? null, patch.appUrl ?? null,
        toFlag(patch.public), patch.stopReason ?? null, toFlag(patch.continued), finished, id,
      );
      mustChange(changes, id);
    },
    /**
     * Processing of a runner event: apply and last_seq are one transaction.
     * false: the event with this number is already processed, apply is not called.
     */
    handleEvent: (runId: string, seq: number, apply: () => void): boolean =>
      transaction(() => {
        const current = getRun(runId);
        if (!current) throw new Error(`no such record: ${runId}`);
        if (seq <= current.lastSeq) return false;
        const applied: unknown = apply();
        if (applied instanceof Promise) throw new Error("async is not allowed inside a transaction");
        run("UPDATE runs SET last_seq = ? WHERE id = ?", seq, runId);
        return true;
      }),

    createDecision: (d: NewDecision) => {
      run(
        `INSERT INTO decisions (id, run_id, tool_use_id, category, tool, input_json, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        d.id, d.runId, d.toolUseId ?? null, d.category, d.tool, JSON.stringify(d.input ?? null),
        d.status ?? "pending", time(),
      );
    },
    getDecision,
    /** In creation order. */
    listDecisions: (runId: string): DecisionRecord[] =>
      all(DecisionRow, "SELECT * FROM decisions WHERE run_id = ? ORDER BY rowid", runId),
    /** Writing a result field again is an error, and then nothing is written. */
    recordResult: (id: string, result: DecisionResult) =>
      transaction(() => {
        const current = getDecision(id);
        if (!current) throw new Error(`no such record: ${id}`);
        const taken = Object.entries(result).filter(
          ([key, value]) => value !== undefined && current[key as keyof DecisionResult] !== null,
        );
        if (taken.length) throw new Error(`outcome is already recorded: ${taken.map(([key]) => key).join(", ")}`);
        run(
          `UPDATE decisions SET summary = COALESCE(summary, ?), verdict_json = COALESCE(verdict_json, ?),
            basis = COALESCE(basis, ?), card_ids = COALESCE(card_ids, ?), needs_owner = COALESCE(needs_owner, ?),
            checkpoint_id = COALESCE(checkpoint_id, ?), checkpoint_error = COALESCE(checkpoint_error, ?),
            pause_ms = COALESCE(pause_ms, ?) WHERE id = ?`,
          result.summary ?? null, toJson(result.verdict), result.basis ?? null, toJson(result.cardIds),
          toFlag(result.needsOwner), result.checkpointId ?? null, result.checkpointError ?? null,
          result.pauseMs ?? null, id,
        );
      }),
    setDecisionStatus: (id: string, status: DecisionStatus) =>
      mustChange(run("UPDATE decisions SET status = ? WHERE id = ?", status, id).changes, id),
    setOwnerVerdict: (id: string, verdict: z.infer<typeof OwnerVerdictSchema>, reason?: string) => {
      const { changes } = run(
        "UPDATE decisions SET owner_verdict = ?, owner_reason = ? WHERE id = ?", verdict, reason ?? null, id,
      );
      mustChange(changes, id);
    },

    addTry: (entry: { callId: string; addressHash: string; response: Decision }) => {
      run(
        "INSERT INTO try_log (call_id, address_hash, created_at, response_json) VALUES (?, ?, ?, ?)",
        entry.callId, entry.addressHash, time(), JSON.stringify(entry.response),
      );
    },
    /** /try checks since the moment since; without addressHash: across all addresses. */
    countTries: (since: Date, addressHash?: string): number => {
      const row = sql
        .prepare("SELECT COUNT(*) AS n FROM try_log WHERE created_at >= ? AND address_hash = COALESCE(?, address_hash)")
        .get(since.toISOString(), addressHash ?? null);
      return Number(row?.n);
    },
    /** The last saved answer for a ready-made call. */
    savedTry: (callId: string): Decision | undefined =>
      all(
        z.object({ responseJson: json(DecisionSchema) }),
        "SELECT response_json FROM try_log WHERE call_id = ? ORDER BY id DESC LIMIT 1",
        callId,
      )[0]?.responseJson,
  };
}
