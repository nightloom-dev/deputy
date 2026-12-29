// Машина deputy: закрытый сервис admin и публичный http из одного процесса. docs/architecture/contracts/web.md.
// Вход на admin делает Fly.io, не наш код; наш код принимает POST только со своей страницы.
// Запущенный как процесс (`node src/deputy/server.ts`) собирает deputy целиком.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { CardSchema, NightLimitsSchema, RulesSchema, type Decide, type EvalResults, type Night } from "../contract.ts";
import { CardIdTaken, openDb, type Db, type Run } from "./db.ts";
import { makeDecide } from "./decide.ts";
import { makeJudge } from "./judge.ts";
import { makeKeepAwake, makeNight, makeRunner } from "./night.ts";
import { cardsPage } from "./pages/cards.ts";
import { homePage, publicRunPage } from "./pages/public.ts";
import { asked, type Forks } from "./pages/redo.ts";
import { reportPage } from "./pages/report.ts";
import { loadResults } from "./pages/results.ts";
import { adminPage, head } from "./pages/board.ts";
import { html } from "./pages/html.ts";
import { lastValues, START_FIELDS, startPage, type StartValues } from "./pages/start.ts";
import { loadTranslations, translatable, type Translations } from "./pages/translations.ts";
import { TRY_CALLS, tryPage } from "./pages/try.ts";
import { makeSprites, platformCall } from "./sprites.ts";

export type Deps = {
  db: Db; night: Night; decide: Decide; videoUrl?: string; results?: EvalResults; translations?: Translations;
  now?: () => Date; // часы лимитов /try; те же, что у базы
};

type Reply = { status: number; type?: string; body?: string | Buffer; location?: string; keep?: true };
type Route = {
  method: "GET" | "POST";
  path: RegExp;
  anyOrigin?: true; // только /cards/import: туда ходит скрипт, а не страница
  handle: (req: IncomingMessage, id: string) => Reply | Promise<Reply>;
};

const MAX_BODY_BYTES = 5 * 1024 * 1024;
const HOUR_MS = 3_600_000;
const TRIES_PER_HOUR = 5; // с одного адреса
const TRIES_PER_DAY = 200; // на всех

const text = (status: number, body: string): Reply => ({ status, type: "text/plain", body });
const htmlPage = (body: string): Reply => ({ status: 200, type: "text/html", body });
const NOT_FOUND = text(404, "not found");

const FONTS_DIR = new URL("pages/fonts/", import.meta.url);
const FONTS = new Map(
  readdirSync(FONTS_DIR).filter((name) => name.endsWith(".woff2")).map((name) => [name, readFileSync(new URL(name, FONTS_DIR))]),
);
const fontRoute: Route = {
  method: "GET",
  path: /^\/fonts\/([^/]+)$/,
  handle: (_req, name) => {
    const body = FONTS.get(name);
    return body ? { status: 200, type: "font/woff2", body, keep: true } : NOT_FOUND;
  },
};

/** null — тело больше лимита; остаток дочитывается, чтобы клиент получил ответ. */
async function readBody(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  return size > MAX_BODY_BYTES ? null : Buffer.concat(chunks).toString("utf8");
}

async function importCards(db: Db, req: IncomingMessage): Promise<Reply> {
  const body = await readBody(req);
  if (body === null) return text(413, "слишком большой файл");
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return text(400, "не JSON");
  }
  const cards = z.array(CardSchema).safeParse(json);
  if (!cards.success) return text(400, z.prettifyError(cards.error));
  try {
    return { status: 200, type: "application/json", body: JSON.stringify({ added: db.addCards(cards.data) }) };
  } catch (error) {
    if (error instanceof CardIdTaken) return text(409, error.message);
    throw error;
  }
}

const StartSchema = z.object({ task: z.string().trim().min(1), rules: RulesSchema, limits: NightLimitsSchema });

const INPUT_PROBLEMS: Record<string, string> = {
  task: "Задача пустая",
  maxTurns: "Ходы — целое число больше нуля",
  maxBudgetUsd: "Доллары — число больше нуля",
  maxHours: "Часы — число больше нуля",
};

/** Поля обычной формы; папки в apiPaths и schemaPaths — через пробел или с новой строки. */
async function startRun(db: Db, night: Night, req: IncomingMessage): Promise<Reply> {
  const body = await readBody(req);
  if (body === null) return text(413, "слишком большая задача");
  const form = new URLSearchParams(body);
  const values = Object.fromEntries(START_FIELDS.map((name) => [name, form.get(name) ?? ""])) as StartValues;
  const paths = (list: string) => list.split(/\s+/).filter(Boolean);
  // Клавиатура inputmode="decimal" с русской раскладкой может дать только запятую.
  const decimal = (value: string) => Number(value.replace(",", "."));
  const args = StartSchema.safeParse({
    task: values.task,
    rules: { apiPaths: paths(values.apiPaths), schemaPaths: paths(values.schemaPaths), projectType: values.projectType },
    limits: {
      maxTurns: Number(values.maxTurns),
      maxBudgetUsd: decimal(values.maxBudgetUsd),
      maxHours: decimal(values.maxHours),
    },
  });
  if (!args.success) {
    const problems = args.error.issues.map((issue) => INPUT_PROBLEMS[String(issue.path.at(-1))] ?? issue.message);
    return { ...htmlPage(startPage(values, { problem: problems.join(". "), running: db.unfinishedRuns()[0] })), status: 400 };
  }
  // Ночь одна: на work идёт только одна сессия. Между проверкой и start нет await — двух ночей не начать.
  const [current] = db.unfinishedRuns();
  if (current) return { ...htmlPage(startPage(values, { problem: "Новая ночь не начата", running: current })), status: 409 };
  return { status: 303, location: `/runs/${await night.start(args.data)}` };
}

const nightData = (db: Db, run: Run) => ({ run, decisions: db.listDecisions(run.id), cards: db.listCards() });

/** Переделка ночи — последняя; на странице самой переделки показана она, даже если уже заменена. */
function forks(db: Db, run: Run): Forks {
  const runs = db.listRuns();
  const original = run.parentRunId ? db.getRun(run.parentRunId) : run;
  const redone = run.parentRunId ? run : runs.find((r) => r.parentRunId === run.id);
  return { lastFork: runs.find((r) => r.parentRunId), versions: original && redone && [original, redone] };
}

const report = (db: Db, run: Run | undefined): Reply =>
  htmlPage(reportPage(run && { ...nightData(db, run), ...forks(db, run) }, db.unfinishedRuns()[0]));

const newNight = (db: Db): Reply =>
  htmlPage(startPage(lastValues(db.listRuns()[0]), { running: db.unfinishedRuns()[0] }));

/** Весь файл переводов, строки этой ночи и последних ответов /try без перевода — с пустым значением (ADR-0021, 0029). */
function translationsFile(db: Db, id: string, translations: Translations): Reply {
  const run = db.getRun(id);
  if (!run) return NOT_FOUND;
  const { decisions, cards } = nightData(db, run);
  const tries = TRY_CALLS.flatMap((call) => db.savedTry(call.id) ?? []);
  const empty = Object.fromEntries(translatable(decisions, cards, tries).map((line) => [line, ""]));
  return { status: 200, type: "application/json", body: `${JSON.stringify({ ...empty, ...translations }, null, 2)}\n` };
}

/** Повторное нажатие ничего не меняет. */
function publish(db: Db, id: string): Reply {
  if (!db.getRun(id)) return NOT_FOUND;
  db.updateRun(id, { public: true });
  return { status: 303, location: `/runs/${id}` };
}

const cardList = (db: Db, req: IncomingMessage): Reply => {
  const decisions = db.listRuns().flatMap((run) => db.listDecisions(run.id));
  const { searchParams } = new URL(req.url ?? "", "http://admin");
  return htmlPage(cardsPage(db.listCards(), decisions, Object.fromEntries(searchParams), db.unfinishedRuns()[0]));
};

/** Повторное нажатие ничего не меняет; решение без ответа согласовать нечем. */
function agree(db: Db, id: string): Reply {
  const decision = db.getDecision(id);
  if (!decision) return NOT_FOUND;
  if (decision.status === "pending") return text(409, "решения ещё нет");
  if (decision.ownerVerdict === null) db.setOwnerVerdict(id, "agree");
  return { status: 303, location: `/runs/${decision.runId}#d-${id}` };
}

/** Что не так с переделкой, знает night: его причину показываем владельцу как есть. */
async function redo(db: Db, night: Night, req: IncomingMessage, id: string): Promise<Reply> {
  const body = await readBody(req);
  if (body === null) return text(413, "слишком большая причина");
  const decision = db.getDecision(id);
  if (!decision) return NOT_FOUND;
  const form = new URLSearchParams(body);
  const questions = decision.category === "question" ? (asked(decision.input) ?? []) : [];
  const answers = Object.fromEntries(
    questions.flatMap(({ question, multiSelect }, i) => {
      const picked = form.getAll(`answer-${i}`);
      return picked.length ? [[question, multiSelect ? picked : picked[0]!]] : [];
    }),
  );
  try {
    const runId = await night.redo({
      decisionId: id, reason: form.get("reason") ?? "", answers, replaceFork: form.has("replaceFork"),
    });
    return { status: 303, location: `/runs/${runId}` };
  } catch (error) {
    console.error(error);
    const problem = error instanceof Error ? error.message : String(error);
    const back = html`<p>${problem}</p><a class="button" href="/runs/${decision.runId}#d-${id}">Вернуться к отчёту</a>`;
    const title = "Переделка не запущена";
    return { ...htmlPage(adminPage(title, head({ title, lead: back }), { running: db.unfinishedRuns()[0] })), status: 409 };
  }
}

const adminRoutes = ({ db, night, translations = {} }: Deps): Route[] => [
  { method: "GET", path: /^\/$/, handle: () => report(db, db.listRuns()[0]) },
  {
    method: "GET",
    path: /^\/runs\/([^/]+)$/,
    handle: (_req, id) => {
      const run = db.getRun(id);
      return run ? report(db, run) : NOT_FOUND;
    },
  },
  {
    method: "GET",
    path: /^\/runs\/([^/]+)\/translations\.json$/,
    handle: (_req, id) => translationsFile(db, id, translations),
  },
  { method: "GET", path: /^\/runs$/, handle: () => newNight(db) },
  { method: "POST", path: /^\/runs$/, handle: (req) => startRun(db, night, req) },
  { method: "POST", path: /^\/runs\/([^/]+)\/publish$/, handle: (_req, id) => publish(db, id) },
  { method: "POST", path: /^\/decisions\/([^/]+)\/agree$/, handle: (_req, id) => agree(db, id) },
  { method: "POST", path: /^\/decisions\/([^/]+)\/redo$/, handle: (req, id) => redo(db, night, req, id) },
  { method: "GET", path: /^\/cards$/, handle: (req) => cardList(db, req) },
  { method: "POST", path: /^\/cards\/import$/, anyOrigin: true, handle: (req) => importCards(db, req) },
  {
    method: "POST",
    path: /^\/cards\/([^/]+)\/disable$/,
    handle: (_req, id) => {
      if (!db.listCards().some((c) => c.id === id)) return NOT_FOUND;
      db.disableCard(id);
      return { status: 303, location: "/cards" };
    },
  },
];

/**
 * Живое решение по готовому вызову. Лимиты проверяются до модели; идущие проверки тоже в счёт, иначе
 * одновременные запросы прошли бы все. Отказ по лимиту не считается и показывает сохранённый ответ.
 */
function tryCall({ db, decide, translations, now = () => new Date() }: Deps): Route["handle"] {
  const running: string[] = []; // хэши адресов идущих проверок
  return async (req) => {
    const body = await readBody(req);
    if (body === null) return text(413, "слишком большой запрос");
    const id = new URLSearchParams(body).get("call");
    const call = TRY_CALLS.find((c) => c.id === id);
    if (!call) return text(400, "нет такого вызова");

    // Адрес посетителя за прокси Fly.io (A-14); в базу — только хэш.
    const address = String(req.headers["fly-client-ip"] ?? req.socket.remoteAddress);
    const hash = createHash("sha256").update(address).digest("hex");
    const since = (hours: number) => new Date(now().getTime() - hours * HOUR_MS);
    const saved = db.savedTry(call.id);
    if (
      db.countTries(since(1), hash) + running.filter((h) => h === hash).length >= TRIES_PER_HOUR ||
      db.countTries(since(24)) + running.length >= TRIES_PER_DAY
    ) {
      return htmlPage(tryPage({ call, decision: saved, saved: true, cards: db.listCards(), translations }));
    }

    running.push(hash);
    try {
      const decision = await decide(call.input);
      // Сбой модели тоже в счёт, но прежний сохранённый ответ не затирает.
      const keep = decision.basis === "error" ? (db.savedTry(call.id) ?? decision) : decision;
      db.addTry({ callId: call.id, addressHash: hash, response: keep });
      return htmlPage(tryPage({ call, decision, saved: false, cards: db.listCards(), translations }));
    } finally {
      running.splice(running.indexOf(hash), 1);
    }
  };
}

const publicRoutes = (deps: Deps): Route[] => [
  { method: "POST", path: /^\/try$/, handle: tryCall(deps) },
  {
    method: "GET",
    path: /^\/$/,
    handle: () => {
      const { db, videoUrl, results, translations } = deps;
      const nights = db.listRuns().filter((run) => run.public).map((run) => nightData(db, run));
      return htmlPage(homePage(nights, { videoUrl, results, translations }));
    },
  },
  {
    method: "GET",
    path: /^\/runs\/([^/]+)$/,
    // Закрытая ночь и несуществующая отвечают одинаково.
    handle: (_req, id) => {
      const { db, translations } = deps;
      const run = db.getRun(id);
      return run?.public ? htmlPage(publicRunPage(nightData(db, run), translations)) : NOT_FOUND;
    },
  },
];

/** Маршрут ищется раньше проверки источника: чужой для порта путь — 404, а не «нет доступа». */
async function dispatch(routes: Route[], req: IncomingMessage): Promise<Reply> {
  const [path = ""] = (req.url ?? "").split("?");
  for (const route of routes) {
    const match = req.method === route.method ? route.path.exec(path) : null;
    if (!match) continue;
    if (route.method === "POST" && !route.anyOrigin && req.headers["sec-fetch-site"] !== "same-origin") {
      return text(403, "только со своей страницы");
    }
    return route.handle(req, match[1] ?? "");
  }
  return NOT_FOUND;
}

function send(res: ServerResponse, { status, type, body, location, keep }: Reply): void {
  res.writeHead(status, {
    ...(type && { "content-type": typeof body === "string" ? `${type}; charset=utf-8` : type }),
    ...(keep && { "cache-control": "public, max-age=86400" }),
    ...(location && { location }),
    "x-content-type-options": "nosniff",
  });
  res.end(body);
}

const service = (routes: Route[], port: number): Server =>
  createServer((req, res) => {
    dispatch(routes, req).then(
      (reply) => send(res, reply),
      (error: unknown) => {
        console.error(error);
        send(res, text(500, "ошибка сервера"));
      },
    );
  }).listen(port);

/** Поднимает оба сервиса; порт 0 — любой свободный. */
export const listen = (deps: Deps, ports = { admin: 8081, http: 8080 }): { admin: Server; http: Server } => ({
  admin: service([...adminRoutes(deps), fontRoute], ports.admin),
  http: service([...publicRoutes(deps), fontRoute], ports.http),
});

/** Адрес приложения на Sprite по шаблону DEPUTY_APP_URL (A-63); без `{sprite}` адреса нет. */
export const appUrlFrom = (template = ""): ((sprite: string) => string) | undefined =>
  template.includes("{sprite}") ? (sprite) => template.replace("{sprite}", sprite) : undefined;

/** Сборка машины deputy. Всё, что зависит от стенда, — из окружения; по умолчанию — как его ставит provision.sh. */
function main(env: NodeJS.ProcessEnv): void {
  const dbPath = env.DEPUTY_DB || fileURLToPath(new URL("../../data/deputy.db", import.meta.url));
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = openDb(dbPath);
  const work = env.DEPUTY_WORK_SPRITE || "work";
  // Подмена адреса runner на work; форки всегда по внутреннему имени Sprite.
  const runnerUrl = env.DEPUTY_RUNNER_URL;
  const workUrl = `http://runner--${work}.sprite.internal`;
  const toRunner: typeof fetch = (url, init) =>
    fetch(runnerUrl ? String(url).replace(workUrl, runnerUrl) : url, init);
  const decide = makeDecide({ cards: db.activeCards, judge: makeJudge(), now: () => new Date() });
  const appUrl = appUrlFrom(env.DEPUTY_APP_URL);
  const night = makeNight({
    ...(appUrl && { appUrl }),
    db,
    decide,
    sprites: makeSprites(platformCall(), (ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    sprite: work,
    runner: (sprite) => makeRunner(sprite, toRunner),
    keepAwake: makeKeepAwake(),
    now: () => new Date(),
  });
  const servers = listen(
    {
      db,
      night,
      decide,
      videoUrl: env.DEPUTY_VIDEO_URL,
      results: loadResults(env.DEPUTY_RESULTS || fileURLToPath(new URL("../../results.json", import.meta.url))),
      translations: loadTranslations(
        env.DEPUTY_TRANSLATIONS || fileURLToPath(new URL("../../translations.json", import.meta.url)),
      ),
    },
    { admin: Number(env.DEPUTY_ADMIN_PORT ?? 8081), http: Number(env.DEPUTY_HTTP_PORT ?? 8080) },
  );
  for (const [name, server] of Object.entries(servers)) {
    server.once("listening", () => console.log(`${name}: порт ${(server.address() as AddressInfo).port}`));
  }
  void night.recover();
}

if (import.meta.main) main(process.env);
