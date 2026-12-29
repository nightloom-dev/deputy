// Оба порта deputy на записанной ночи, без сети: для Playwright и просмотра отчёта.
// Ночь проходит через настоящие night и правила решения; runner, Sprites и модель заменены заглушками.
// Карточки ниже выдуманы для демо.
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { ACTION_OPTION, RunnerEventSchema, type Card, type Judge, type RunnerEvent } from "../src/contract.ts";
import { openDb } from "../src/deputy/db.ts";
import { makeDecide } from "../src/deputy/decide.ts";
import { makeNight, type Runner } from "../src/deputy/night.ts";
import { listen } from "../src/deputy/server.ts";

const RUN_ID = "run-night-1";
const CLOSED_RUN_ID = "run-closed-1"; // её не публикует никто: AC-9 проверяет, что снаружи её нет

const card = (id: string, category: Card["category"], question: string, why: string): Card => ({
  id, category, question, why,
  options: [], recommended: null, chosen: null, rejected: [],
  projectType: "hackathon", source: `session:demo:${id}`, date: "2026-12-20", active: true,
});
const CARDS = [
  card("d-0001", "dependency", "Add Redis for the queue?", "no Redis for a single queue, Postgres is enough"),
  card("d-0002", "delete", "Delete the old sending code?", "keep the old code until the new one has been tried on real people"),
];

// Заглушка модели: по подстроке входа — название действия и карточка против него.
const KNOWN = [
  { mark: "ioredis", summary: "Add Redis for the queue", cardId: "d-0001" },
  { mark: "git rm", summary: "Delete the old email sending code", cardId: "d-0002" },
  { mark: "migrations", summary: "Add a table for the email queue" },
  { mark: "mailhog", summary: "Add the mailhog service" },
  { mark: "retry sending", summary: "Choose how many times to retry an email" },
];

const judge: Judge = async ({ input, category }) => {
  const found = KNOWN.find((k) => JSON.stringify(input).includes(k.mark));
  if (!found) return null;
  const matches = found.cardId
    ? [{ cardId: found.cardId, option: ACTION_OPTION, relation: "against" as const }]
    : [];
  return { summary: found.summary, category, matches };
};

/** Форк переделки: ответ владельца принят, ход сразу закончен. */
function forkRunner(lastSeq: number): Runner {
  let runId = RUN_ID; // до POST /run в форке события исходной ночи
  return {
    run: async (request) => void (runId = request.runId),
    stop: async () => {},
    events: async function* () {
      yield { seq: lastSeq + 1, ts: new Date().toISOString(), runId, type: "done", result: "Done", costUsd: 0.1, turns: 1 };
    },
    state: async () => ({ runId, sessionId: null, status: "deferred", lastSeq }),
  };
}

async function recordNight() {
  const events: RunnerEvent[] = readFileSync(new URL("../fixtures/night.jsonl", import.meta.url), "utf8")
    .trim()
    .split("\n")
    .map((line) => RunnerEventSchema.parse(JSON.parse(line)));
  const db = openDb(":memory:");
  db.addCards(CARDS);
  const setup = {
    task: "Send emails through a queue",
    rules: { apiPaths: ["src/api"], schemaPaths: ["migrations"], projectType: "hackathon" },
    limits: { maxTurns: 100, maxBudgetUsd: 5, maxHours: 8 },
  };
  // создана раньше записанной: отчёт на / остаётся за последней ночью
  db.createRun({ id: CLOSED_RUN_ID, sprite: "work", ...setup });
  db.updateRun(CLOSED_RUN_ID, { status: "done" });
  let ids = 0;
  const decide = makeDecide({ cards: db.activeCards, judge, now: () => new Date("2026-12-26T22:00:00Z") });
  const night = makeNight({
    db,
    sprite: "work",
    decide,
    sprites: { checkpoint: async () => {}, fork: async () => {}, destroy: async () => {} },
    keepAwake: { hold: async () => {}, release: async () => {} },
    runner: (sprite) => sprite !== "work" ? forkRunner(events.at(-1)!.seq) : ({
      run: async () => {},
      stop: async () => {},
      events: async function* () {
        yield* events;
      },
      // после error в записи ночь сверяется с runner: ход идёт, дальше есть непрочитанное
      state: async () => ({ runId: RUN_ID, sessionId: null, status: "running" as const, lastSeq: events.at(-1)!.seq }),
    }),
    now: () => new Date(),
    newId: () => (ids++ ? `demo-${ids - 1}` : RUN_ID),
  });
  await night.start(setup);
  await night.settled();
  return { db, night, decide };
}

/** Поднимает оба сервиса, когда ночь уже записана; порт 0 — любой свободный. */
export async function startDemo(ports?: { admin: number; http: number }) {
  const { db, night, decide } = await recordNight();
  const servers = listen({ db, night, decide }, ports);
  await Promise.all([once(servers.admin, "listening"), once(servers.http, "listening")]);
  return { db, ...servers };
}

// PORT — порт admin (свой у каждой worktree), публичный рядом; без него — 8081 и 8080.
if (import.meta.main) {
  const port = Number(process.env.PORT);
  await startDemo(port ? { admin: port, http: port + 1000 } : undefined);
  console.log(`admin: http://localhost:${port || 8081}/  http: http://localhost:${port ? port + 1000 : 8080}/`);
}
