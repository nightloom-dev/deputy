import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTION_OPTION, type Card, type Decision } from "../../contract.ts";
import { quote } from "./quote.ts";
import { translatable, verdictStrings } from "./translations.ts";

const card: Card = {
  id: "d-1", source: "session:s1", question: "Переименовать поля?", options: [], recommended: null,
  chosen: "Не трогать", rejected: ["Новые имена рядом", "Писать на owner@example.com"], why: "Не трогать",
  category: "public_api", projectType: "любой", date: "2026-12-27", active: true,
};
const decision = (kind: "deny" | "allow"): Decision => ({
  verdict: { kind, reason: "Reason" }, basis: "cards", cardIds: ["d-1"], summary: "New names", needsOwner: false,
});
const shown = (kind: "deny" | "allow", translations = {}) =>
  verdictStrings(decision(kind), [card]).quotes.map((q) => quote(q, translations).markup).join("");

test("a denial names the options refused then, in English where there is a translation; an approval does not", () => {
  assert.match(shown("deny"), /<p>Refused then: “Новые имена рядом”, “Писать на \[email\]”<\/p>$/);
  assert.match(shown("deny", { "Новые имена рядом": "New names next to them" }), /<p>Refused then: “New names next to them”, “Писать/);
  assert.doesNotMatch(shown("allow"), /Refused then/);
});

test("отвергнутые варианты запрета попадают в список на перевод", () => {
  assert.deepEqual(translatable([], [card], [decision("deny")]), ["Не трогать", "Новые имена рядом", "Писать на [email]"]);
  assert.deepEqual(translatable([], [card], [decision("allow")]), ["Не трогать"]);
});

test("служебный вариант действия из переделки не показывается и не переводится", () => {
  const redone = { ...card, rejected: [ACTION_OPTION] };
  const { quotes } = verdictStrings(decision("deny"), [redone]);
  assert.doesNotMatch(quote(quotes[0]!, {}).markup, /Refused then/);
  assert.deepEqual(translatable([], [redone], [decision("deny")]), ["Не трогать"]);
});

test("перевод каждого варианта вырезается отдельно: кавычка в соседнем не мешает", () => {
  const translations = { "Новые имена рядом": 'one "and', "Писать на [email]": 'password="+abc1hunter' };
  assert.doesNotMatch(shown("deny", translations), /abc1hunter/);
});
