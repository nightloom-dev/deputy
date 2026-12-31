import assert from "node:assert/strict";
import { test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { ACTION_OPTION } from "../contract.ts";
import type { Card, DecisionInput, Judgement } from "../contract.ts";
import { makeDecide } from "./decide.ts";
import { makeJudge } from "./judge.ts";

const answer: Judgement = {
  summary: "Add Redis",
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

/** The real SDK with a fake network: shows exactly what would have gone out. */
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
  question: "Is Redis needed?",
  options: ["Redis (Recommended)", "Postgres"],
  recommended: "Redis (Recommended)",
  chosen: "Postgres",
  rejected: ["Redis (Recommended)"],
  why: "I do not want one more service",
  category: "dependency",
  projectType: "hackathon",
  source: "session:a:1",
  date: "2026-12-20",
  active: true,
  ...extra,
});

const cards = [card("d-0001"), card("d-0002", { category: "schema" }), card("d-0003", { active: false })];

const action: DecisionInput = {
  tool: "Bash",
  input: { command: "npm i ioredis", description: "Installing the best client for the queue" },
  category: "dependency",
  projectType: "hackathon",
};

const question: DecisionInput = {
  tool: "AskUserQuestion",
  input: {
    questions: [
      {
        question: "Where to keep the queue?",
        header: "I would take Redis",
        multiSelect: false,
        options: [
          { label: "Redis (Recommended)", description: "faster than anything" },
          { label: "Postgres", description: "slower" },
        ],
      },
    ],
  },
  category: "question",
  projectType: "hackathon",
};

type Data = { decision: Record<string, unknown>; cards: { id: string }[] };
const data = (body: Record<string, unknown>): Data =>
  JSON.parse((body.messages as { content: string }[])[0]!.content);

test("AC-13: an action is sent without description, with active cards of all categories (ADR-0027)", async () => {
  const { judge, sent } = fake();
  assert.deepEqual(await judge(action, cards), answer);
  assert.equal(sent.length, 1);
  const { decision, cards: given } = data(sent[0]!.body);
  assert.deepEqual(decision, { tool: "Bash", input: { command: "npm i ioredis" }, stoppedFor: "dependency", options: [ACTION_OPTION] });
  assert.deepEqual(given.map((c) => c.id), ["d-0001", "d-0002"]);
  assert.doesNotMatch(sent[0]!.raw, /best client|recommended/i);
});

test("AC-13: only the text and options remain of a question, cards of all categories", async () => {
  const { judge, sent } = fake();
  await judge(question, cards);
  const { decision, cards: given } = data(sent[0]!.body);
  assert.deepEqual(decision, { question: "Where to keep the queue?", options: ["Redis", "Postgres"] });
  assert.deepEqual(given.map((c) => c.id), ["d-0001", "d-0002"]);
  assert.doesNotMatch(sent[0]!.raw, /recommended|I would take|faster|slower/i);
});

test("request: model, answer schema, foreign text apart from instructions, the placeholder is not sent (A-18)", async (t) => {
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
  assert.doesNotMatch(String(first!.body.system), /ioredis|one more service/);
  assert.equal(first!.headers.get("x-api-key"), null);
  assert.equal(first!.headers.get("authorization"), null);
});

test("an own key (not a placeholder) is sent in the request", async () => {
  const { judge, sent } = fake(undefined, "sk-ant-own");
  await judge(action, cards);
  assert.equal(sent[0]!.headers.get("authorization"), "Bearer sk-ant-own");
});

const failures: [string, () => Response][] = [
  [
    "network error",
    () => {
      throw new TypeError("fetch failed");
    },
  ],
  ["gateway error", () => new Response("overloaded", { status: 529 })],
  ["refusal", () => reply(JSON.stringify(answer), "refusal")],
  ["cut off by max_tokens", () => reply(JSON.stringify(answer), "max_tokens")],
  ["answer does not match the schema", () => reply(JSON.stringify({ summary: "x" }))],
  ["not JSON", () => reply("allow")],
];

for (const [name, respond] of failures) {
  test(`AC-25, INV-16: ${name}: three attempts with pauses, then null`, async () => {
    const { judge, sent, pauses } = fake(respond);
    assert.equal(await judge(action, cards), null);
    assert.equal(sent.length, 3);
    assert.deepEqual(pauses, [1_000, 4_000]);
  });
}

test("AC-25: a successful retry gives an answer", async () => {
  let calls = 0;
  const { judge, sent } = fake(() => reply(++calls < 3 ? "garbage" : JSON.stringify(answer)));
  assert.deepEqual(await judge(action, cards), answer);
  assert.equal(sent.length, 3);
});

test("ADR-0027: a package for a rejected service is denied by a service card", async () => {
  const redis = card("d-0009", { category: "service" });
  const { judge, sent } = fake(() =>
    reply(JSON.stringify({ ...answer, matches: [{ cardId: "d-0009", option: ACTION_OPTION, relation: "against" }] })),
  );
  const decide = makeDecide({ cards: () => [redis], judge, now: () => new Date("2026-12-27T00:00:00Z") });
  const { verdict, cardIds } = await decide(action);
  // The fake client matches d-0009 on any request: without this check the category filter is not visible.
  assert.deepEqual(data(sent[0]!.body).cards.map((c) => c.id), ["d-0009"]);
  assert.equal(verdict.kind, "deny");
  assert.deepEqual(cardIds, ["d-0009"]);
});

/** d-0001 is against the action, d-0002 is for it: they answer different questions unless the clash answer says otherwise. */
const mixed: Judgement = {
  ...answer,
  matches: [...answer.matches, { cardId: "d-0002", option: ACTION_OPTION, relation: "for" }],
};
const clashing = (clash: unknown) => {
  let calls = 0;
  return fake(() => reply(JSON.stringify(++calls === 1 ? mixed : clash)));
};

for (const [name, clash, left] of [
  ["a yes to another part of the action does not outvote the no", { broken: ["d-0001"], sameQuestion: [] }, ["d-0001"]],
  ["the owner changed their mind: both cards stay", { broken: ["d-0001"], sameQuestion: ["d-0002"] }, ["d-0001", "d-0002"]],
  ["a no the action does not break is dropped", { broken: [], sameQuestion: [] }, ["d-0002"]],
] as const) {
  test(`ADR-0037: ${name}`, async () => {
    const { judge, sent } = clashing(clash);
    assert.deepEqual((await judge(action, cards))?.matches.map((m) => m.cardId), left);
    assert.equal(sent.length, 2);
    const { action: seen, no, yes } = JSON.parse((sent[1]!.body.messages as { content: string }[])[0]!.content);
    assert.equal(seen.tool, "Bash");
    assert.deepEqual([no, yes].map((side) => side.map((c: { id: string }) => c.id)), [["d-0001"], ["d-0002"]]);
    assert.doesNotMatch(sent[1]!.raw, /best client|recommended/i);
  });
}

test("ADR-0037: no answer about the clash: null, so the action is held", async () => {
  const { judge, sent } = clashing({ broken: "?" });
  assert.equal(await judge(action, cards), null);
  assert.equal(sent.length, 4);
});

for (const [name, clash] of [
  ["a foreign id in broken", { broken: ["d-OOO1"], sameQuestion: [] }],
  ["a yes id in broken", { broken: ["d-0002"], sameQuestion: [] }],
] as const) {
  test(`ADR-0037, INV-15, INV-16: ${name} is not an answer: null`, async () => {
    const { judge, sent } = clashing(clash);
    assert.equal(await judge(action, cards), null);
    assert.equal(sent.length, 4);
  });
}

test("ADR-0037, INV-15: a card without the owner's phrase does not remove another card", async () => {
  const { judge, sent } = clashing({ broken: ["d-0001"], sameQuestion: [] });
  const judged = await judge(action, [card("d-0001", { why: " " }), card("d-0002")]);
  assert.deepEqual(judged, mixed);
  assert.equal(sent.length, 1);
});

test("ADR-0037, INV-15: a match of an option that is not the action's does not remove another card", async () => {
  const foreign: Judgement = {
    ...mixed,
    matches: [{ cardId: "d-0001", option: "skip it", relation: "against" }, mixed.matches[1]!],
  };
  const { judge, sent } = fake(() => reply(JSON.stringify(foreign)));
  assert.deepEqual(await judge(action, cards), foreign);
  assert.equal(sent.length, 1);
});

test("ADR-0037: options of one question are not a clash, one request", async () => {
  const { judge, sent } = clashing(null);
  await judge(question, cards);
  assert.equal(sent.length, 1);
});

test("a question of the wrong shape: null without a request", async () => {
  const { judge, sent } = fake();
  assert.equal(await judge({ ...question, input: { questions: [] } }, cards), null);
  assert.equal(sent.length, 0);
});
