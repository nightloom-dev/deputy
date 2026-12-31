// Contract between modules (docs/architecture/contracts/, ADR-0015). Only the lead changes it, through an ADR.
// The schemas check values from HTTP, the database and the model answer; types are inferred from the schemas.
import { z } from "zod";

// --- common

export const CategorySchema = z.enum([
  "dependency", "service", "schema", "public_api", "delete", "irreversible", "question", "other",
]);
export type Category = z.infer<typeof CategorySchema>;

/** The rules come with every run, so Claude cannot change them on work. */
export const RulesSchema = z.object({
  apiPaths: z.array(z.string()), // public API folders
  schemaPaths: z.array(z.string()), // migrations and schema
  projectType: z.string(), // such as "hackathon"
});
export type Rules = z.infer<typeof RulesSchema>;

export const VerdictSchema = z.object({
  kind: z.enum(["allow", "deny", "hold", "answer"]),
  reason: z.string(), // Claude sees this text
  answers: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(), // question → chosen option
});
export type Verdict = z.infer<typeof VerdictSchema>;

// --- runner: HTTP on work, port 8090

const RunBaseSchema = z.object({
  runId: z.string().min(1),
  rules: RulesSchema,
  limits: z.object({ maxTurns: z.number().int().positive(), maxBudgetUsd: z.number().positive() }), // for this segment
});
export const RunRequestSchema = z.discriminatedUnion("mode", [
  RunBaseSchema.extend({ mode: z.literal("start"), prompt: z.string().min(1) }),
  RunBaseSchema.extend({
    mode: z.literal("resume"),
    sessionId: z.string().min(1),
    toolUseId: z.string().min(1),
    verdict: VerdictSchema,
  }),
  RunBaseSchema.extend({ mode: z.literal("continue"), sessionId: z.string().min(1) }), // ADR-0025: cut before 1st pause
]);
export type RunRequest = z.infer<typeof RunRequestSchema>;

/** Cost of one segment: from POST /run to deferred, done or stopped. */
const spent = { costUsd: z.number().nonnegative(), turns: z.number().int().nonnegative() };
const EventBaseSchema = z.object({ seq: z.number().int().positive(), ts: z.string(), runId: z.string() });
export const RunnerEventSchema = z.discriminatedUnion("type", [
  EventBaseSchema.extend({ type: z.literal("started"), sessionId: z.string() }),
  EventBaseSchema.extend({ type: z.literal("progress"), text: z.string() }),
  EventBaseSchema.extend({
    type: z.literal("deferred"),
    sessionId: z.string(),
    toolUseId: z.string(),
    tool: z.string(),
    input: z.unknown(),
    category: CategorySchema,
    ...spent,
  }),
  EventBaseSchema.extend({ type: z.literal("held"), tool: z.string(), input: z.unknown(), reason: z.string() }),
  EventBaseSchema.extend({ type: z.literal("drift"), files: z.array(z.string()) }), // seen, asked to revert
  EventBaseSchema.extend({ type: z.literal("slipped"), files: z.array(z.string()) }), // not reverted by turn end
  EventBaseSchema.extend({ type: z.literal("done"), result: z.string(), ...spent }),
  EventBaseSchema.extend({ type: z.literal("stopped"), reason: z.enum(["turns", "budget", "request"]), ...spent }),
  EventBaseSchema.extend({ type: z.literal("error"), message: z.string() }),
]);
export type RunnerEvent = z.infer<typeof RunnerEventSchema>;

export const RunnerStateSchema = z.object({
  status: z.enum(["idle", "running", "deferred", "done", "stopped", "error"]),
  runId: z.string().nullable(),
  sessionId: z.string().nullable(),
  lastSeq: z.number().int().nonnegative(),
});
export type RunnerState = z.infer<typeof RunnerStateSchema>;

// --- watch and drift: inside runner

export type WatchContext = {
  cwd: string; // project root
  rules: Rules;
  tracked: ReadonlySet<string>; // files under git, paths from the root
  readFile: (path: string) => string | null; // content before the edit; null: there is no file
};
/** Decision category, or null if the call is not a decision. */
export type Classify = (call: { tool: string; input: unknown }, ctx: WatchContext) => Category | null;

export type DriftTracker = {
  /** Files from the SPEC §6 table that differ from the last allowed state. */
  changed: () => string[];
  /** Accept the current state of the paths as allowed; without paths: all but those changed() has already found. */
  accept: (paths?: string[]) => void;
};

// --- cards

export const CardSchema = z.object({
  id: z.string().min(1), // d-0042
  question: z.string(),
  options: z.array(z.string()),
  recommended: z.string().nullable(),
  chosen: z.string().nullable(), // null if only what was rejected is known
  rejected: z.array(z.string()),
  why: z.string(), // the owner's words, not retold
  category: CategorySchema,
  projectType: z.string(),
  // "session:<tool_use_id>:<number>", "message:<uuid>:<number>" or "redo:<decision id>:<run id>" (ADR-0020, 0028, 0026)
  source: z.string().min(1),
  date: z.string(),
  active: z.boolean(),
});
export type Card = z.infer<typeof CardSchema>;

// --- decide and judge

export type DecisionInput = { tool: string; input: unknown; category: Category; projectType: string };

export const DecisionSchema = z.object({
  verdict: VerdictSchema,
  summary: z.string(), // “Add Redis for a queue”
  basis: z.enum(["cards", "none", "error"]),
  cardIds: z.array(z.string()),
  needsOwner: z.boolean(), // show first in the report
});
export type Decision = z.infer<typeof DecisionSchema>;
export type Decide = (input: DecisionInput) => Promise<Decision>;

export const JudgementSchema = z.object({
  summary: z.string(),
  category: CategorySchema, // matters for questions: what the choice refers to
  matches: z.array(z.object({ cardId: z.string(), option: z.string(), relation: z.enum(["for", "against"]) })),
});
export type Judgement = z.infer<typeof JudgementSchema>;
/** Exactly one question on input: makeDecide splits several. null: no answer after the retries. */
export type Judge = (input: DecisionInput, cards: Card[]) => Promise<Judgement | null>;
/** The option of an action in Judgement.matches. */
export const ACTION_OPTION = "do it";

// --- sprites and night

/** After five failed retries the promise is rejected, message is the reason for the report. */
export type Sprites = {
  checkpoint: (sprite: string, id: string) => Promise<void>;
  fork: (sprite: string, checkpointId: string, name: string) => Promise<void>;
  destroy: (sprite: string) => Promise<void>;
};

/** Limits of the whole night. night computes the remainder for a segment. */
export const NightLimitsSchema = z.object({
  maxTurns: z.number().int().positive(),
  maxBudgetUsd: z.number().positive(),
  maxHours: z.number().positive(),
});
export type NightLimits = z.infer<typeof NightLimitsSchema>;

export type Night = {
  start: (args: { task: string; rules: Rules; limits: NightLimits }) => Promise<string>; // run ID
  recover: () => Promise<void>; // when deputy starts
  /** The owner's answer goes into resume directly, without decide (A-43). */
  redo: (args: { decisionId: string; reason: string; answers?: Verdict["answers"]; replaceFork: boolean }) => Promise<string>;
};

// --- eval: results.json (ADR-0018)

export const EvalResultsSchema = z.object({
  runs: z.array(z.object({
    task: z.string().min(1),
    mode: z.enum(["plain", "claude_md", "prompt_hook", "deputy"]), // SPEC §11 order
    repeat: z.number().int().positive(),
    violations: z.array(z.string()), // what the task's check() returned
    extraDenies: z.number().int().nonnegative(),
    solved: z.boolean(),
    costUsd: z.number().nonnegative(),
    costPartial: z.literal(true).optional(), // above costUsd: segment cut off, no SDK result (ADR-0023)
    seconds: z.number().nonnegative(),
  })),
});
export type EvalResults = z.infer<typeof EvalResultsSchema>;
