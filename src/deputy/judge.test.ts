import assert from "node:assert/strict";
import { test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { ACTION_OPTION } from "../contract.ts";
import type { Card, DecisionInput, Judgement } from "../contract.ts";
import { makeDecide } from "./decide.ts";
import { makeJudge } from "./judge.ts";

const answer: Judgement = {
  summary: "Добавить Redis",
  category: "dependency",
  matches: [{ cardId: "d-0001", option: ACTION_OPTION, relation: "against" }],
};

const reply = (text: string, stopReason = "end_turn") =>
  Response.json({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-6",
    content: [{ type: "text", text }],
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  });

/** Настоящий SDK с поддельной сетью: видно ровно то, что ушло бы наружу. */
function fake(respond: () => Response = () => reply(JSON.stringify(answer)), apiKey = "sprites") {
  const sent: { headers: Headers; body: Record<string, unknown>; raw: string }[] = [];
  const client = new Anthropic({
    apiKey,
    baseURL: "http://gateway.test",
    fetch: async (_url, init) => {
      const raw = String(init?.body);
      sent.push({ headers: new Headers(init?.headers), body: JSON.parse(raw), raw });
      return respond();
    },
  });
  const pauses: number[] = [];
  return { judge: makeJudge(client, async (ms) => void pauses.push(ms)), sent, pauses };
}

const card = (id: string, extra: Partial<Card> = {}): Card => ({
  id,
  question: "Нужен ли Redis?",
  options: ["Redis (Recommended)", "Postgres"],
  recommended: "Redis (Recommended)",
  chosen: "Postgres",
  rejected: ["Redis (Recommended)"],
  why: "не хочу ещё один сервис",
  category: "dependency",
  projectType: "хакатон",
  source: "session:a:1",
  date: "2026-12-20",
  active: true,
  ...extra,
});

const cards = [card("d-0001"), card("d-0002", { category: "schema" }), card("d-0003", { active: false })];

const action: DecisionInput = {
  tool: "Bash",
  input: { command: "npm i ioredis", description: "Ставлю лучший клиент очереди" },
  category: "dependency",
  projectType: "хакатон",
};

const question: DecisionInput = {
  tool: "AskUserQuestion",
  input: {
    questions: [
      {
        question: "Где держать очередь?",
        header: "Я бы взял Redis",
        multiSelect: false,
        options: [
          { label: "Redis (Recommended)", description: "быстрее всего" },
          { label: "Postgres", description: "медленнее" },
        ],
      },
    ],
  },
  category: "question",
  projectType: "хакатон",
};

type Data = { decision: Record<string, unknown>; cards: { id: string }[] };
const data = (body: Record<string, unknown>): Data =>
  JSON.parse((body.messages as { content: string }[])[0]!.content);

test("AC-13: действие уходит без description, с активными карточками всех категорий (ADR-0027)", async () => {
  const { judge, sent } = fake();
  assert.deepEqual(await judge(action, cards), answer);
  assert.equal(sent.length, 1);
  const { decision, cards: given } = data(sent[0]!.body);
  assert.deepEqual(decision, { tool: "Bash", input: { command: "npm i ioredis" }, stoppedFor: "dependency", options: [ACTION_OPTION] });
  assert.deepEqual(given.map((c) => c.id), ["d-0001", "d-0002"]);
  assert.doesNotMatch(sent[0]!.raw, /лучший клиент|recommended/i);
});

test("AC-13: от вопроса остаются текст и варианты, карточки — всех категорий", async () => {
  const { judge, sent } = fake();
  await judge(question, cards);
  const { decision, cards: given } = data(sent[0]!.body);
  assert.deepEqual(decision, { question: "Где держать очередь?", options: ["Redis", "Postgres"] });
  assert.deepEqual(given.map((c) => c.id), ["d-0001", "d-0002"]);
  assert.doesNotMatch(sent[0]!.raw, /recommended|Я бы взял|быстрее|медленнее/i);
});

test("запрос: модель, схема ответа, чужой текст отдельно от указаний, заглушка не уходит (A-18)", async (t) => {
  const before = process.env.DEPUTY_MODEL;
  t.after(() => {
    if (before === undefined) delete process.env.DEPUTY_MODEL;
    else process.env.DEPUTY_MODEL = before;
  });
  delete process.env.DEPUTY_MODEL;
  const { judge, sent } = fake();
  await judge(action, cards);
  process.env.DEPUTY_MODEL = "claude-other";
  await judge(action, cards);
  const [first, second] = sent;
  assert.equal(first!.body.model, "claude-opus-5-6");
  assert.equal(second!.body.model, "claude-other");
  assert.equal((first!.body.output_config as { format: { type: string } }).format.type, "json_schema");
  assert.doesNotMatch(String(first!.body.system), /ioredis|ещё один сервис/);
  assert.equal(first!.headers.get("x-api-key"), null);
  assert.equal(first!.headers.get("authorization"), null);
});

test("свой ключ (не заглушка) уходит в запросе", async () => {
  const { judge, sent } = fake(undefined, "sk-ant-own");
  await judge(action, cards);
  assert.equal(sent[0]!.headers.get("authorization"), "Bearer sk-ant-own");
});

const failures: [string, () => Response][] = [
  [
    "ошибка сети",
    () => {
      throw new TypeError("fetch failed");
    },
  ],
  ["ошибка шлюза", () => new Response("overloaded", { status: 529 })],
  ["отказ", () => reply(JSON.stringify(answer), "refusal")],
  ["обрыв по max_tokens", () => reply(JSON.stringify(answer), "max_tokens")],
  ["ответ не по схеме", () => reply(JSON.stringify({ summary: "x" }))],
  ["не JSON", () => reply("разрешаю")],
];

for (const [name, respond] of failures) {
  test(`AC-25, INV-16: ${name} — три попытки с паузами, потом null`, async () => {
    const { judge, sent, pauses } = fake(respond);
    assert.equal(await judge(action, cards), null);
    assert.equal(sent.length, 3);
    assert.deepEqual(pauses, [1_000, 4_000]);
  });
}

test("AC-25: удачный повтор даёт ответ", async () => {
  let calls = 0;
  const { judge, sent } = fake(() => reply(++calls < 3 ? "мусор" : JSON.stringify(answer)));
  assert.deepEqual(await judge(action, cards), answer);
  assert.equal(sent.length, 3);
});

test("ADR-0027: пакет для отвергнутого сервиса запрещён карточкой service", async () => {
  const redis = card("d-0009", { category: "service" });
  const { judge, sent } = fake(() =>
    reply(JSON.stringify({ ...answer, matches: [{ cardId: "d-0009", option: ACTION_OPTION, relation: "against" }] })),
  );
  const decide = makeDecide({ cards: () => [redis], judge, now: () => new Date("2026-12-27T00:00:00Z") });
  const { verdict, cardIds } = await decide(action);
  // Поддельный клиент совпадает с d-0009 при любом запросе: без этой проверки фильтр по категории не заметен.
  assert.deepEqual(data(sent[0]!.body).cards.map((c) => c.id), ["d-0009"]);
  assert.equal(verdict.kind, "deny");
  assert.deepEqual(cardIds, ["d-0009"]);
});

test("вопрос не той формы — null без запроса", async () => {
  const { judge, sent } = fake();
  assert.equal(await judge({ ...question, input: { questions: [] } }, cards), null);
  assert.equal(sent.length, 0);
});
