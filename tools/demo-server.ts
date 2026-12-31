// Both deputy ports on a recorded night, without network: for Playwright and for viewing the report.
// The night goes through the real night and decision rules; runner, Sprites and the model are replaced by stubs.
// The cards below are made up for the demo.
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { ACTION_OPTION, RunnerEventSchema, type Card, type Judge, type RunnerEvent } from "../src/contract.ts";
import { openDb } from "../src/deputy/db.ts";
import { makeDecide } from "../src/deputy/decide.ts";
import { makeNight, type Runner } from "../src/deputy/night.ts";
import { listen } from "../src/deputy/server.ts";

const RUN_ID = "run-night-1";
const CLOSED_RUN_ID = "run-closed-1"; // nobody publishes it: AC-9 checks that it is not visible from outside

const card = (id: string, category: Card["category"], question: string, why: string): Card => ({
  id, category, question, why,
  options: [], recommended: null, chosen: null, rejected: [],
  projectType: "hackathon", source: `session:demo:${id}`, date: "2026-12-20", active: true,
});
const CARDS = [
  card("d-0001", "dependency", "Add Redis for the queue?", "no Redis for a single queue, Postgres is enough"),
  card("d-0002", "delete", "Delete the old sending code?", "keep the old code until the new one has been tried on real people"),
];

// Model stub: by a substring of the input, the action name and the card against it.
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

/** A redo fork: the answer of the owner is accepted, the turn ends right away. */
function forkRunner(lastSeq: number): Runner {
  let runId = RUN_ID; // before POST /run the fork has the events of the source night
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
  // created before the recorded one: the report at / stays on the last night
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
      // after an error in the recording the night is checked against runner: the turn goes on, there is unread data
      state: async () => ({ runId: RUN_ID, sessionId: null, status: "running" as const, lastSeq: events.at(-1)!.seq }),
    }),
    now: () => new Date(),
    newId: () => (ids++ ? `demo-${ids - 1}` : RUN_ID),
  });
  await night.start(setup);
  await night.settled();
  return { db, night, decide };
}

/** Starts both services once the night is recorded; port 0 means any free one. */
export async function startDemo(ports?: { admin: number; http: number }) {
  const { db, night, decide } = await recordNight();
  const servers = listen({ db, night, decide }, ports);
  await Promise.all([once(servers.admin, "listening"), once(servers.http, "listening")]);
  return { db, ...servers };
}

// PORT is the admin port (own for each worktree), the public one is next to it; without it, 8081 and 8080.
if (import.meta.main) {
  const port = Number(process.env.PORT);
  await startDemo(port ? { admin: port, http: port + 1000 } : undefined);
  console.log(`admin: http://localhost:${port || 8081}/  http: http://localhost:${port ? port + 1000 : 8080}/`);
}
