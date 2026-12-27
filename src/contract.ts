// Контракт между модулями (docs/architecture/contracts/, ADR-0015). Меняет только лид, через ADR.
// Схемы проверяют значения из HTTP, базы и ответа модели; типы выводятся из схем.
import { z } from "zod";

// --- common

export const CategorySchema = z.enum([
  "dependency", "service", "schema", "public_api", "delete", "irreversible", "question", "other",
]);
export type Category = z.infer<typeof CategorySchema>;

/** Правила приходят с каждым запуском, поэтому Claude не может изменить их на work. */
export const RulesSchema = z.object({
  apiPaths: z.array(z.string()), // папки публичного API
  schemaPaths: z.array(z.string()), // миграции и схема
  projectType: z.string(), // например "хакатон"
});
export type Rules = z.infer<typeof RulesSchema>;

export const VerdictSchema = z.object({
  kind: z.enum(["allow", "deny", "hold", "answer"]),
  reason: z.string(), // этот текст увидит Claude
  answers: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(), // вопрос → выбранный вариант
});
export type Verdict = z.infer<typeof VerdictSchema>;

// --- runner: HTTP на work, порт 8090

const RunBaseSchema = z.object({
  runId: z.string().min(1),
  rules: RulesSchema,
  limits: z.object({ maxTurns: z.number().int().positive(), maxBudgetUsd: z.number().positive() }), // на этот отрезок
});
export const RunRequestSchema = z.discriminatedUnion("mode", [
  RunBaseSchema.extend({ mode: z.literal("start"), prompt: z.string().min(1) }),
  RunBaseSchema.extend({
    mode: z.literal("resume"),
    sessionId: z.string().min(1),
    toolUseId: z.string().min(1),
    verdict: VerdictSchema,
  }),
  RunBaseSchema.extend({ mode: z.literal("continue"), sessionId: z.string().min(1) }), // ADR-0025: ход оборвался до первой паузы
]);
export type RunRequest = z.infer<typeof RunRequestSchema>;

/** Расход одного отрезка: от POST /run до deferred, done или stopped. */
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
  EventBaseSchema.extend({ type: z.literal("drift"), files: z.array(z.string()) }), // замечено, Claude просят вернуть
  EventBaseSchema.extend({ type: z.literal("slipped"), files: z.array(z.string()) }), // к концу хода не вернул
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

// --- watch и drift: внутри runner

export type WatchContext = {
  cwd: string; // корень проекта
  rules: Rules;
  tracked: ReadonlySet<string>; // файлы под git, пути от корня
  readFile: (path: string) => string | null; // содержимое до правки; null — файла нет
};
/** Категория решения или null, если вызов не решение. */
export type Classify = (call: { tool: string; input: unknown }, ctx: WatchContext) => Category | null;

export type DriftTracker = {
  /** Файлы из таблицы SPEC §6, которые отличаются от последнего разрешённого состояния. */
  changed: () => string[];
  /** Принять текущее состояние путей как разрешённое; без путей — всех, кроме уже найденных changed(). */
  accept: (paths?: string[]) => void;
};

// --- cards

export const CardSchema = z.object({
  id: z.string().min(1), // d-0042
  question: z.string(),
  options: z.array(z.string()),
  recommended: z.string().nullable(),
  chosen: z.string().nullable(), // null, если известно только, что отвергнуто
  rejected: z.array(z.string()),
  why: z.string(), // слова владельца, без пересказа
  category: CategorySchema,
  projectType: z.string(),
  // "session:<tool_use_id>:<номер>", "message:<uuid>:<номер>" или "redo:<id решения>:<id запуска>" (ADR-0020, 0028, 0026)
  source: z.string().min(1),
  date: z.string(),
  active: z.boolean(),
});
export type Card = z.infer<typeof CardSchema>;

// --- decide и judge

export type DecisionInput = { tool: string; input: unknown; category: Category; projectType: string };

export const DecisionSchema = z.object({
  verdict: VerdictSchema,
  summary: z.string(), // «Добавить Redis для очереди»
  basis: z.enum(["cards", "none", "error"]),
  cardIds: z.array(z.string()),
  needsOwner: z.boolean(), // показать в отчёте первым
});
export type Decision = z.infer<typeof DecisionSchema>;
export type Decide = (input: DecisionInput) => Promise<Decision>;

export const JudgementSchema = z.object({
  summary: z.string(),
  category: CategorySchema, // важно для вопросов: к чему относится выбор
  matches: z.array(z.object({ cardId: z.string(), option: z.string(), relation: z.enum(["for", "against"]) })),
});
export type Judgement = z.infer<typeof JudgementSchema>;
/** Вопрос на входе ровно один: несколько вопросов делит makeDecide. null — нет ответа после повторов. */
export type Judge = (input: DecisionInput, cards: Card[]) => Promise<Judgement | null>;
/** Вариант действия в Judgement.matches. */
export const ACTION_OPTION = "сделать";

// --- sprites и night

/** После пяти неудачных повторов промис отклоняется, message — причина для отчёта. */
export type Sprites = {
  checkpoint: (sprite: string, id: string) => Promise<void>;
  fork: (sprite: string, checkpointId: string, name: string) => Promise<void>;
  destroy: (sprite: string) => Promise<void>;
};

/** Лимиты всей ночи. Остаток на отрезок считает night. */
export const NightLimitsSchema = z.object({
  maxTurns: z.number().int().positive(),
  maxBudgetUsd: z.number().positive(),
  maxHours: z.number().positive(),
});
export type NightLimits = z.infer<typeof NightLimitsSchema>;

export type Night = {
  start: (args: { task: string; rules: Rules; limits: NightLimits }) => Promise<string>; // ID запуска
  recover: () => Promise<void>; // при старте deputy
  /** Ответ владельца идёт в resume напрямую, без decide (A-43). */
  redo: (args: { decisionId: string; reason: string; answers?: Verdict["answers"]; replaceFork: boolean }) => Promise<string>;
};

// --- eval: results.json (ADR-0018)

export const EvalResultsSchema = z.object({
  runs: z.array(z.object({
    task: z.string().min(1),
    mode: z.enum(["plain", "claude_md", "prompt_hook", "deputy"]), // порядок SPEC §11
    repeat: z.number().int().positive(),
    violations: z.array(z.string()), // что вернула check() задачи
    extraDenies: z.number().int().nonnegative(),
    solved: z.boolean(),
    costUsd: z.number().nonnegative(),
    costPartial: z.literal(true).optional(), // расход больше costUsd: отрезок оборван без итога SDK (ADR-0023)
    seconds: z.number().nonnegative(),
  })),
});
export type EvalResults = z.infer<typeof EvalResultsSchema>;
