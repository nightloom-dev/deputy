// Импорт прошлых решений из сессий Claude Code (SPEC §9, ADR-0012): найти → вырезать секреты → отдать дальше.
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import type { Card } from "../src/contract.ts";
import { redact } from "../src/redact.ts";

/** То, что уходит в «фрагмент → карточка». Все тексты уже без секретов. */
export type Fragment = { source: string; date: string; projectType: string; why: string } & (
  | { kind: "answer"; question: string; options: string[]; recommended: string | null; chosen: string; rejected: string[] }
  | { kind: "rejection"; tool: string; input: string } // input — вызов в JSON
);
/** null — «это не правило». */
export type ToCard = (fragment: Fragment) => Promise<Card | null>;

export type Files = {
  readdir: (path: string) => Promise<{ name: string; isDirectory: () => boolean; isFile: () => boolean }[]>;
  readFile: (path: string) => Promise<string>;
};
const disk: Files = {
  readdir: (path) => readdir(path, { withFileTypes: true }),
  readFile: (path) => readFile(path, "utf8"),
};

export type ProjectReport = {
  project: string;
  files: number;
  answers: number;
  rejections: number;
  skipped: Record<string, number>; // причина → сколько
};

const USAGE = "Укажите проекты: --include <папка проекта>=<тип проекта>, например --include ~/code/shop=хакатон";

type Include = { project: string; projectType: string };

function parseArgs(args: string[]): Include[] {
  const includes: Include[] = [];
  let listing = false;
  for (const arg of args) {
    if (arg === "--include") {
      listing = true;
      continue;
    }
    const at = arg.lastIndexOf("=");
    if (!listing || arg.startsWith("--") || at < 1 || at === arg.length - 1) {
      throw new Error(`Непонятный аргумент «${arg}». ${USAGE}`);
    }
    includes.push({ project: arg.slice(0, at), projectType: arg.slice(at + 1) });
  }
  if (!includes.length) throw new Error(USAGE);
  return includes;
}

function projectPath(project: string, home: string): string {
  const path = project.replace(/^~(?=\/|$)/, home);
  return path.startsWith("/") ? resolve(path) : path;
}

/** Claude Code называет папку сессий по пути проекта: всё, кроме букв и цифр, — дефис. */
const sessionsDir = (path: string): string => path.replace(/[^A-Za-z0-9]/g, "-");

/** Файлы сессий проекта; null — папки нет. Чужие папки не открываются, ссылки не проходятся. */
async function sessionFiles(dir: string, files: Files): Promise<string[] | null> {
  let entries;
  try {
    entries = await files.readdir(dir);
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw error;
  }
  const found: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...((await sessionFiles(path, files)) ?? []));
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) found.push(path);
  }
  return found.sort();
}

const Block = z.object({
  type: z.string(),
  text: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  input: z.unknown().optional(),
  tool_use_id: z.string().optional(),
  is_error: z.boolean().optional(),
  content: z.unknown().optional(),
});
type Block = z.infer<typeof Block>;
const Line = z.object({
  type: z.string(),
  sessionId: z.string().optional(),
  cwd: z.string().optional(),
  timestamp: z.string().optional(),
  isSidechain: z.boolean().optional(), // переписка субагента: там пишет не владелец
  isMeta: z.boolean().optional(),
  isCompactSummary: z.boolean().optional(),
  message: z.object({ content: z.union([z.string(), z.array(Block)]) }).optional(),
  toolUseResult: z.unknown().optional(),
});
type Line = z.infer<typeof Line>;
const Answers = z.object({
  questions: z.array(z.object({ question: z.string(), options: z.array(z.object({ label: z.string() })) })),
  answers: z.record(z.string(), z.unknown()),
});

// string[] — несколько выбранных (Verdict.answers, SPEC §5).
const Answer = z.union([z.string(), z.array(z.string())]).optional();

const REJECTED = "The user doesn't want to proceed";
// Причина, вписанная прямо в окно отказа, приходит внутри результата инструмента.
const SAID = /the user said:\n([\s\S]*?)(?:\n\nNote: The user's next message|$)/;
// Служебные записи от имени пользователя — не слова владельца.
const SERVICE = /^(?:\[Request interrupted|<(?:command-|local-command-|bash-|task-notification))/;

// Напоминания и вставки IDE (открытый файл, выделенное) харнесс дописывает в сообщение владельца.
const INSERTED = /<(system-reminder|ide_[a-z_]+)>[\s\S]*?<\/\1>/g;

const blocksOf = (line: Line): Block[] => (Array.isArray(line.message?.content) ? line.message.content : []);

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : (z.array(Block).safeParse(content).data ?? []).map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("\n");

/** Что владелец написал в этой записи; пусто — не его сообщение. */
function ownerText(line: Line): string {
  if (line.type !== "user" || line.isMeta || line.isCompactSummary) return "";
  if (blocksOf(line).some((b) => b.type === "tool_result")) return "";
  const text = textOf(line.message?.content).replace(INSERTED, "").trim();
  return SERVICE.test(text) ? "" : text;
}

function answerFragments(result: unknown, base: Omit<Fragment & { kind: "answer" }, AnswerField>, skip: Skip): Fragment[] {
  const parsed = Answers.safeParse(result);
  if (!parsed.success) return skip("ответ не читается");
  return parsed.data.questions.flatMap(({ question, options }, index) => {
    const answer = Answer.safeParse(parsed.data.answers[question]);
    if (!answer.success) return skip("ответ не читается");
    const chosen = Array.isArray(answer.data) ? answer.data.join(", ") : answer.data;
    if (!chosen) return skip("вопрос без ответа");
    const labels = options.map((o) => o.label);
    // Несколько выбранных приходят одной строкой через запятую.
    const parts = chosen.split(", ");
    const split = !labels.includes(chosen) && parts.every((p) => labels.includes(p)) ? parts : [chosen];
    const picked = Array.isArray(answer.data) ? answer.data : split;
    const recommended = labels.find((l) => /\((?:Recommended|рекоменду[^)]*)\)/i.test(l));
    return {
      ...base,
      source: index ? `${base.source}#${index + 1}` : base.source, // source — ключ: у каждого вопроса свой
      why: redact(chosen), // A-21
      question: redact(question),
      options: labels.map(redact),
      recommended: recommended === undefined ? null : redact(recommended),
      chosen: redact(chosen),
      rejected: labels.filter((l) => !picked.includes(l)).map(redact),
    };
  });
}
type AnswerField = "why" | "question" | "options" | "recommended" | "chosen" | "rejected";
type Skip = (reason: string) => [];

const count = (report: ProjectReport, reason: string) => {
  report.skipped[reason] = (report.skipped[reason] ?? 0) + 1;
};

type Rejection = { source: string; date: string; tool: string; input: string };

/**
 * Продолженная сессия копирует историю в новый файл, поэтому память о вызовах общая на все файлы.
 * seen — вызовы, из которых уже вышел фрагмент. unresolved — отказы, которые пока не засчитаны:
 * сообщение владельца может быть только в копии, так что в отчёт они идут после всех файлов.
 */
type Calls = { seen: Set<string>; unresolved: Map<string, { report: ProjectReport; reason: string }> };

/** Фрагменты одного файла. project — полный путь проекта из --include. */
function parseSession(
  text: string,
  file: string,
  { project, projectType }: Include,
  known: Calls,
  report: ProjectReport,
): Fragment[] {
  const found: Fragment[] = [];
  const calls = new Map<string, Block>();
  let waiting: (Rejection & { id: string })[] = []; // отказы, после которых владелец ещё ничего не написал
  const skip: Skip = (reason) => (count(report, reason), []);
  const repeat = () => skip("повтор из продолженной сессии");
  const postpone = (id: string, reason: string) => known.unresolved.set(id, { report, reason });
  const reject = ({ id, ...rejection }: Rejection & { id: string }, message: string) => {
    if (known.seen.has(id)) return void repeat();
    known.seen.add(id);
    report.rejections++;
    found.push({ kind: "rejection", ...rejection, projectType, why: redact(message) });
  };
  const drop = () => {
    for (const { id } of waiting) postpone(id, "отказ без сообщения владельца");
    waiting = [];
  };

  for (const [index, raw] of text.split("\n").entries()) {
    if (!raw.trim()) continue;
    let line: Line;
    try {
      line = Line.parse(JSON.parse(raw));
    } catch {
      skip("строка не читается");
      continue;
    }
    if (line.isSidechain) continue;
    // Одна папка сессий бывает у разных проектов (/w/shop/old и /w/shop-old), поэтому верим только cwd записи.
    if (line.message && line.cwd !== project && !line.cwd?.startsWith(join(project, "/"))) {
      drop(); // что было в пропущенной записи, неизвестно: следующее сообщение уже не про отказ
      skip(line.cwd ? "запись другого проекта" : "запись без cwd");
      continue;
    }

    const message = ownerText(line);
    if (message) {
      for (const rejection of waiting) reject(rejection, message);
      waiting = [];
      continue;
    }
    const source = `session:${line.sessionId ?? basename(file, ".jsonl")}:${index + 1}`;
    const date = line.timestamp ?? "";
    for (const block of blocksOf(line)) {
      if (block.type === "tool_use" && block.id) {
        drop(); // Claude пошёл дальше: более позднее сообщение уже не про отказ
        calls.set(block.id, block);
      }
      const id = block.tool_use_id;
      if (block.type !== "tool_result" || !id) continue;
      const result = textOf(block.content);
      const rejected = block.is_error === true && result.startsWith(REJECTED);
      const call = calls.get(id);
      if (!rejected && call?.name !== "AskUserQuestion") continue;
      if (known.seen.has(id)) {
        repeat();
        continue;
      }
      if (!rejected) {
        known.seen.add(id);
        const answers = answerFragments(line.toolUseResult, { kind: "answer", source, date, projectType }, skip);
        report.answers += answers.length;
        found.push(...answers);
      } else if (!call?.name) {
        postpone(id, "отказ без вызова");
      } else {
        const rejection = { id, source, date, tool: call.name, input: redact(JSON.stringify(call.input ?? null)) };
        const said = SAID.exec(result)?.[1]?.trim();
        if (said) reject(rejection, said);
        else waiting.push(rejection);
      }
    }
  }
  drop();
  return found;
}

/** Без --include — ошибка до первого файлового вызова (INV-13). */
export async function readSessions(
  args: string[],
  home: string,
  files: Files = disk,
): Promise<{ fragments: Fragment[]; reports: ProjectReport[] }> {
  const fragments: Fragment[] = [];
  const reports: ProjectReport[] = [];
  const known: Calls = { seen: new Set(), unresolved: new Map() };
  for (const { project, projectType } of parseArgs(args)) {
    const report: ProjectReport = { project, files: 0, answers: 0, rejections: 0, skipped: {} };
    reports.push(report);
    const path = projectPath(project, home);
    const paths = await sessionFiles(join(home, ".claude", "projects", sessionsDir(path)), files);
    if (!paths) report.skipped["папка проекта не найдена"] = 1;
    for (const file of paths ?? []) {
      report.files++;
      const text = await files.readFile(file);
      fragments.push(...parseSession(text, file, { project: path, projectType }, known, report));
    }
  }
  for (const [id, { report, reason }] of known.unresolved) if (!known.seen.has(id)) count(report, reason);
  return { fragments, reports };
}

export async function importCards(
  args: string[],
  { home, toCard, files }: { home: string; toCard: ToCard; files?: Files },
): Promise<{ cards: Card[]; reports: ProjectReport[] }> {
  const { fragments, reports } = await readSessions(args, home, files);
  const cards: Card[] = [];
  for (const fragment of fragments) {
    const card = await toCard(fragment);
    if (card) cards.push(card);
  }
  return { cards, reports };
}

export function formatReports(reports: ProjectReport[]): string {
  return reports
    .flatMap((r) => [
      `${r.project}: файлов ${r.files}, ответов на вопросы ${r.answers}, отказов ${r.rejections}`,
      ...Object.entries(r.skipped).map(([reason, count]) => `  пропущено — ${reason}: ${count}`),
    ])
    .join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const { reports } = await readSessions(process.argv.slice(2), homedir());
    console.log(formatReports(reports));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
