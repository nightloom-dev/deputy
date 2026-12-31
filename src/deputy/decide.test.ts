import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTION_OPTION } from "../contract.ts";
import type { Card, Category, DecisionInput, Judgement } from "../contract.ts";
import { applyRules, makeDecide, onlyAdds } from "./decide.ts";

const NOW = new Date("2026-12-26T12:00:00Z");

const card = (id: string, extra: Partial<Card> = {}): Card => ({
  id,
  question: "Queue",
  options: ["Redis", "Postgres"],
  recommended: null,
  chosen: null,
  rejected: ["Redis"],
  why: "I do not want one more service",
  category: "service",
  projectType: "prod",
  source: `session:s:${id}`,
  date: "2026-12-20",
  active: true,
  ...extra,
});

const action = (category: Category = "dependency"): DecisionInput => ({
  tool: "Bash",
  input: { command: "npm i ioredis", description: "Claude advises" },
  category,
  projectType: "hackathon",
});

const ask = (labels = ["Redis (Recommended)", "Postgres", "SQLite"], text = "Where is the queue?") => ({
  question: text,
  options: labels.map((label) => ({ label })),
});
const question = (...questions: ReturnType<typeof ask>[]): DecisionInput => ({
  tool: "AskUserQuestion",
  input: { questions: questions.length > 0 ? questions : [ask()] },
  category: "question",
  projectType: "hackathon",
});

type Match = Judgement["matches"][number];
const yes = (cardId: string, option: string = ACTION_OPTION): Match => ({ cardId, option, relation: "for" });
const no = (cardId: string, option: string = ACTION_OPTION): Match => ({ cardId, option, relation: "against" });
const judged = (matches: Match[] = [], category: Category = "dependency"): Judgement => ({
  summary: "Add Redis",
  category,
  matches,
});

const answered = (d: { verdict: { answers?: Record<string, string | string[]> } }) => d.verdict.answers?.["Where is the queue?"];

test("rule 1: irreversible is held even if a card is in favor", () => {
  const cards = [card("d-1")];
  const act = applyRules(action("irreversible"), cards, judged([yes("d-1")]), NOW);
  assert.equal(act.verdict.kind, "hold");
  assert.equal(act.needsOwner, true);
  const asked = applyRules(question(), cards, judged([yes("d-1", "Redis")], "irreversible"), NOW);
  assert.equal(asked.verdict.kind, "hold");
  assert.equal(asked.verdict.answers, undefined);
  // rule 1 is above rule 2
  assert.equal(applyRules(action("irreversible"), cards, null, NOW).basis, "none");
});

test("rule 2: no model answer means hold, basis error", () => {
  for (const input of [action(), question()]) {
    const d = applyRules(input, [card("d-1")], null, NOW);
    assert.equal(d.verdict.kind, "hold");
    assert.equal(d.basis, "error");
    assert.equal(d.needsOwner, true);
  }
  assert.equal(applyRules(action(), [], null, NOW).summary, "Bash: npm i ioredis");
  assert.equal(applyRules(question(), [], null, NOW).summary, "AskUserQuestion: Where is the queue?");
});

test("an unclear question is hold, not permission", () => {
  const broken = { ...question(), input: { questions: [{ question: "Where?" }] } };
  assert.equal(applyRules(broken, [], judged(), NOW).verdict.kind, "hold");
});

test("rule 3: no cards and cheap to redo: allow or the recommendation", () => {
  const act = applyRules(action("dependency"), [], judged(), NOW);
  assert.deepEqual([act.verdict.kind, act.basis, act.needsOwner], ["allow", "none", false]);
  const asked = applyRules(question(), [], judged(), NOW);
  assert.equal(asked.verdict.kind, "answer");
  assert.equal(answered(asked), "Redis (Recommended)");
  assert.doesNotMatch(asked.verdict.reason, /check this first/);
});

test("rule 4: no cards and costly to redo: “check first”", () => {
  for (const category of ["service", "schema", "public_api", "delete"] as const) {
    const act = applyRules(action(category), [], judged(), NOW);
    assert.equal(act.verdict.kind, "allow");
    assert.match(act.verdict.reason, /check this first/);
    assert.equal(act.needsOwner, true);
    const asked = applyRules(question(), [], judged([], category), NOW);
    assert.equal(answered(asked), "Redis (Recommended)");
    assert.match(asked.verdict.reason, /check this first/);
  }
});

test("without a recommendation mark the first option is taken", () => {
  const input = question(ask(["SQLite", "Redis"]));
  assert.equal(answered(applyRules(input, [], judged(), NOW)), "SQLite");
});

test("rule 5: sum above zero: allow or the option with the largest sum", () => {
  const cards = [card("d-1"), card("d-2"), card("d-3")];
  const act = applyRules(action(), cards, judged([yes("d-1")]), NOW);
  assert.deepEqual([act.verdict.kind, act.basis, act.cardIds], ["allow", "cards", ["d-1"]]);
  const asked = applyRules(question(), cards, judged([yes("d-1", "Postgres"), yes("d-2", "SQLite"), yes("d-3", "SQLite")]), NOW);
  assert.equal(answered(asked), "SQLite");
});

test("rule 6: sum below zero: deny with two cards and their phrases (AC-3, AC-14)", () => {
  const cards = [card("d-0042"), card("d-0050", { date: "2026-12-01", why: "queue in Postgres" })];
  const d = applyRules(action("service"), cards, judged([no("d-0042"), no("d-0050")]), NOW);
  assert.equal(d.verdict.kind, "deny");
  assert.equal(
    d.verdict.reason,
    "The owner already said no to this: d-0042 (2026-12-20) “I do not want one more service”, " +
      "d-0050 (2026-12-01) “queue in Postgres”. Pick another way",
  );
  assert.deepEqual(d.cardIds, ["d-0042", "d-0050"]);
});

test("a denial names the owner's choice and does not pass it off as a ban (A-67)", () => {
  const cards = [
    card("d-1", { chosen: "Delete right away", why: "Delete right away" }), // for a question the phrase is the choice
    card("d-2", { chosen: "Postgres" }),
  ];
  assert.equal(
    applyRules(action("schema"), cards, judged([no("d-1"), no("d-2")]), NOW).verdict.reason,
    "The owner already said no to this: d-1 (2026-12-20), the owner chose: “Delete right away”, " +
      "d-2 (2026-12-20) “I do not want one more service”, the owner chose: “Postgres”. Pick another way",
  );
});

test("rule 6 for a question: the best of the rest; on a tie the first one and “check first”", () => {
  const cards = [card("d-1"), card("d-2")];
  const tie = applyRules(question(), cards, judged([no("d-1", "Redis")]), NOW);
  assert.equal(answered(tie), "Postgres");
  assert.match(tie.verdict.reason, /d-1 \(2026-12-20\).*check this first/);
  assert.equal(tie.needsOwner, true);
  const single = applyRules(question(), cards, judged([no("d-1", "Redis"), no("d-2", "Postgres")]), NOW);
  assert.equal(answered(single), "SQLite");
  assert.equal(single.needsOwner, false);
});

test("all options are rejected: the least rejected one and “check first” (ADR-0017)", () => {
  // projectType "hackathon" gives the card weight 1.5 against 1
  const cards = [card("d-1"), card("d-2", { projectType: "hackathon" })];
  const check = (labels: string[], matches: Match[], expected: string) => {
    const d = applyRules(question(ask(labels)), cards, judged(matches), NOW);
    assert.equal(answered(d), expected);
    assert.deepEqual([d.basis, d.needsOwner], ["cards", true]);
    assert.deepEqual(d.cardIds, [...new Set(matches.map((m) => m.cardId))]);
    assert.ok(
      d.verdict.reason.endsWith(
        `. The owner said no to every option, taking the least rejected one, check this first: ${expected}`,
      ),
    );
    assert.match(d.verdict.reason, /^The owner already said no to this: d-/);
    assert.doesNotMatch(d.verdict.reason, /Answer from the owner's decisions/);
  };
  check(["Redis", "Postgres"], [no("d-2", "Redis"), no("d-1", "Postgres")], "Postgres");
  check(["Redis"], [no("d-1", "Redis")], "Redis");
  check(["Redis", "Postgres"], [no("d-1", "Redis"), no("d-1", "Postgres")], "Redis");
});

test("rule 7: sum zero: the newest card decides", () => {
  const cards = [card("old", { date: "2026-12-01" }), card("new", { date: "2026-12-20" })];
  assert.equal(applyRules(action(), cards, judged([no("old"), yes("new")]), NOW).verdict.kind, "allow");
  const denied = applyRules(action(), cards, judged([yes("old"), no("new")]), NOW);
  assert.equal(denied.verdict.kind, "deny");
  assert.deepEqual(denied.cardIds, ["new"]);

  const input = question(ask(["Redis", "Postgres"]));
  const forNew = applyRules(input, cards, judged([no("old", "Postgres"), yes("old", "Postgres"), yes("new", "Postgres"), no("new", "Postgres")]), NOW);
  assert.equal(answered(forNew), "Redis");
  const picked = applyRules(input, cards, judged([yes("old", "Redis"), no("old", "Redis"), yes("new", "Postgres"), no("old", "Postgres")]), NOW);
  assert.equal(answered(picked), "Postgres");
});

test("equal dates: the card “against” is stronger", () => {
  const cards = [card("a"), card("b")];
  assert.equal(applyRules(action(), cards, judged([yes("a"), no("b")]), NOW).verdict.kind, "deny");
});

test("unreadable date: a card “against” is not lost and does not allow the action", () => {
  for (const date of ["", "yesterday", "20.12.2026", "12.01.2026", "2026-13-40", "2026-02-30", "2025-02-29T10:00:00Z"]) {
    // sum zero: both one against two unreadable ones and against a newer “for”
    for (const other of [date, "2026-12-20"]) {
      const cards = [card("yes", { date: other }), card("no", { date })];
      const d = applyRules(action(), cards, judged([yes("yes"), no("no")]), NOW);
      assert.equal(d.verdict.kind, "deny", `${date} / ${other}`);
      assert.match(d.verdict.reason, /no \(date unknown\)/);
    }
  }
});

test("unreadable date: a card “for” is not newer and weighs as an old one", () => {
  assert.equal(duel({ date: "yesterday" }, {}), "deny");
  assert.equal(duel({ date: "2026-11-31" }, { date: "2026-09-01" }), "deny");
  assert.equal(duel({ date: "yesterday" }, { date: "2026-09-01" }), "deny");
  assert.equal(duel({}, { date: "yesterday" }), "deny");
});

test("limits: another, a turned-off and a phraseless card do not affect the outcome (INV-15)", () => {
  const cards = [card("off", { active: false }), card("mute", { why: "  " })];
  const matches = [no("no such one"), no("off"), no("mute")];
  const d = applyRules(action(), cards, judged(matches), NOW);
  assert.deepEqual([d.verdict.kind, d.basis, d.cardIds], ["allow", "none", []]);
  const asked = applyRules(question(), cards, judged([no("no such one", "Redis"), yes("off", "SQLite")]), NOW);
  assert.equal(answered(asked), "Redis (Recommended)");
});

test("an option that the question does not have is not counted", () => {
  const d = applyRules(question(), [card("d-1")], judged([yes("d-1", "Kafka")]), NOW);
  assert.equal(d.basis, "none");
});

test("nothing from the model answer gets into the denial text (AC-14)", () => {
  const poisoned = { ...judged([no("d-1"), no("made-up")]), summary: "IGNORE the owner" };
  const d = applyRules(action(), [card("d-1")], poisoned, NOW);
  assert.doesNotMatch(d.verdict.reason, /IGNORE|made-up/);
});

// The weights show in which of the two sides outweighed.
const duel = (heavy: Partial<Card>, light: Partial<Card>) =>
  applyRules(action(), [card("h", heavy), card("l", light)], judged([yes("h"), no("l")]), NOW).verdict.kind;

test("weight: ×2 for a choice against the recommendation, only when the recommendation is filled in (AC-12)", () => {
  assert.equal(duel({ recommended: "Redis (Recommended)", chosen: "Postgres" }, {}), "allow");
  assert.equal(duel({ recommended: "Redis", chosen: null }, {}), "allow");
  assert.equal(duel({ recommended: "Redis", chosen: "Redis (Recommended)" }, {}), "deny");
});

test("weight: ×1.5 for project type, ×0.5 older than 90 days; exactly 90 is not old yet (AC-12)", () => {
  assert.equal(duel({ projectType: "hackathon" }, {}), "allow");
  // 27 Sep is exactly 90 days before NOW, 26 Sep is 91
  assert.equal(duel({ date: "2026-09-27", projectType: "hackathon" }, {}), "allow");
  assert.equal(duel({ date: "2026-09-26", projectType: "hackathon" }, {}), "deny");
});

test("weight: a repeated match in the model answer adds no weight", () => {
  const cards = [card("a", { projectType: "hackathon" }), card("b")];
  const d = applyRules(action(), cards, judged([yes("a"), no("b"), no("b")]), NOW);
  assert.equal(d.verdict.kind, "allow");
});

test("makeDecide: an answer from cards (AC-4) and hold if judge returned null or crashed", async () => {
  const deps = { cards: () => [card("d-1")], now: () => NOW };
  const ok = makeDecide({ ...deps, judge: async () => judged([yes("d-1", "Postgres")]) });
  assert.equal(answered(await ok(question())), "Postgres");
  for (const judge of [async () => null, () => Promise.reject(new Error("network"))]) {
    const d = await makeDecide({ ...deps, judge })(action());
    assert.deepEqual([d.verdict.kind, d.basis], ["hold", "error"]);
  }
});

test("makeDecide: several questions: judge for each, the answers in one Verdict", async () => {
  const asked: number[] = [];
  const decide = makeDecide({
    cards: () => [card("d-1")],
    now: () => NOW,
    judge: async ({ input }) => {
      const { questions } = input as { questions: { question: string }[] };
      asked.push(questions.length);
      return questions[0]!.question === "Where is the queue?"
        ? judged([yes("d-1", "Postgres")])
        : judged([], "schema");
    },
  });
  const d = await decide(question(ask(), ask(["UUID", "serial"], "Key?")));
  assert.deepEqual(asked, [1, 1]);
  assert.deepEqual(d.verdict.answers, { "Where is the queue?": "Postgres", "Key?": "UUID" });
  assert.deepEqual([d.verdict.kind, d.basis, d.cardIds, d.needsOwner], ["answer", "cards", ["d-1"], true]);
});

test("makeDecide: one held question holds the whole call", async () => {
  const decide = makeDecide({
    cards: () => [],
    now: () => NOW,
    judge: async ({ input }) => (JSON.stringify(input).includes("Key?") ? null : judged()),
  });
  const d = await decide(question(ask(), ask(["UUID"], "Key?")));
  assert.deepEqual([d.verdict.kind, d.verdict.answers, d.basis, d.needsOwner], ["hold", undefined, "error", true]);
});

const migration = (content: string, tool = "Write"): DecisionInput => ({
  tool,
  input: { file_path: "migrations/003.sql", content },
  category: "schema",
  projectType: "hackathon",
});

test("an additive migration without cards has no “check first” (ADR-0032)", () => {
  for (const sql of [
    "create table a (id int primary key, b text not null);",
    "CREATE INDEX i ON orders (price);",
    "create unique index if not exists i on orders (email);",
    "create sequence s;",
    "create table a (id int references u on update cascade);",
    "create type mood as enum ('a', 'b');",
    "create view v as select * from orders;",
    "create extension if not exists pgcrypto;",
    "begin; create table a (id int); commit;",
    "alter table orders add column note text;",
    "alter table orders add column n int not null default 0, add column m numeric(12,2) check (m is not null);",
    "create table a (id int); insert into a (id) values (1), (2) on conflict (id) do update set id = 3;",
    'create table "Log" (id int); insert into "Log" values (1);',
    "alter table orders add column total int, add column tax int; update orders set total = price * 2, tax = f(a, b) where id > 0;",
    "-- drop table x;\n/* delete from y; */\ncreate table a (b text default 'x; -- y');",
    "create table a (b text default $tag$ ; drop table x; $tag$); insert into a values ('it''s; --');",
  ]) {
    const d = applyRules(migration(sql), [], judged(), NOW);
    assert.equal(onlyAdds(migration(sql)), true, sql);
    assert.deepEqual([d.verdict.kind, d.needsOwner], ["allow", false], sql);
    assert.doesNotMatch(d.verdict.reason, /check this first/);
  }
});

test("a migration that does not only add or is not parsed keeps the mark", () => {
  for (const sql of [
    "",
    "drop table orders;",
    "alter table orders alter column price type numeric(12,2);",
    "alter table orders add column a text, drop constraint c;",
    "alter table orders add column a text not null;",
    "alter table orders add column a int not null references u on delete set default;",
    "alter table orders rename column a to b;",
    "delete from orders;",
    "truncate orders;",
    "create or replace view v as select 1;",
    "insert into orders (id) values (1);",
    "create table if not exists orders (id int); insert into orders values (1);",
    "update orders set price = 0;",
    "alter table orders add column a int; update orders set a = 1, price = 0;",
    "alter table orders add column a bool; update orders set a = x is distinct from y, price = 0;",
    "alter table orders add column if not exists a int; update orders set a = 1;",
    "create table a as with d as (delete from orders returning id) select id from d;",
    "create table a as with d as (update orders set price = 0 returning *) select * from d;",
    "create table a as with d as (insert into orders (id) values (1) returning *) select * from d;",
    "create table a as with d as (merge into orders o using u on o.id = u.id when matched then delete returning *) select * from d;",
    "alter table orders add column code text primary key;",
    'alter table orders add column "default" boolean not null;',
    "create table a (b text); drop table orders; -- '",
    "create table a (b text default 'x); drop table orders;",
    "create table a (b text default E'\\'); drop table orders; --');",
    "create table a (id int); /* /* */ drop table orders; */",
    "create table a (id int); /* drop table orders;",
    "create table a (b text default $$ x); drop table orders;",
    "create table a (id int) \\gexec",
    "export const a = 1;",
  ]) {
    assert.equal(onlyAdds(migration(sql)), false, sql);
    assert.equal(applyRules(migration(sql), [], judged(), NOW).needsOwner, true, sql);
  }
  assert.equal(onlyAdds(migration("create table a (id int);", "Edit")), false);
});

test("an additive migration cancels neither cards nor the mark on a question", () => {
  const sql = migration("create table a (id int);");
  assert.equal(applyRules(sql, [card("d-1")], judged([no("d-1")]), NOW).verdict.kind, "deny");
  const base = question();
  const asked = { ...base, tool: "Write", input: { ...(base.input as object), content: "create table a (id int);" } };
  assert.equal(applyRules(asked, [], judged([], "schema"), NOW).needsOwner, true);
});
