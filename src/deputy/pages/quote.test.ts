import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTION_OPTION, type Card, type Decision } from "../../contract.ts";
import { quote } from "./quote.ts";
import { translatable, verdictStrings } from "./translations.ts";

// 原文 is “original”: only strings with letters of another script are translated.
const card: Card = {
  id: "d-1", source: "session:s1", question: "Rename the fields?", options: [], recommended: null,
  chosen: "原文: leave as is", rejected: ["原文: new names alongside", "原文: write to owner@example.com"], why: "原文: leave as is",
  category: "public_api", projectType: "any", date: "2026-12-27", active: true,
};
const decision = (kind: "deny" | "allow"): Decision => ({
  verdict: { kind, reason: "Reason" }, basis: "cards", cardIds: ["d-1"], summary: "New names", needsOwner: false,
});
const shown = (kind: "deny" | "allow", translations = {}) =>
  verdictStrings(decision(kind), [card]).quotes.map((q) => quote(q, translations).markup).join("");

test("a denial names the options refused then, in English where there is a translation; an approval does not", () => {
  assert.match(shown("deny"), /<p>Refused then: “原文: new names alongside”, “原文: write to \[email\]”<\/p>$/);
  assert.match(shown("deny", { "原文: new names alongside": "New names next to them" }), /<p>Refused then: “New names next to them”, “原文: write/);
  assert.doesNotMatch(shown("allow"), /Refused then/);
});

test("the rejected options of a denial get into the list for translation", () => {
  assert.deepEqual(translatable([], [card], [decision("deny")]), ["原文: leave as is", "原文: new names alongside", "原文: write to [email]"]);
  assert.deepEqual(translatable([], [card], [decision("allow")]), ["原文: leave as is"]);
});

test("the service action option from a redo is not shown and not translated", () => {
  const redone = { ...card, rejected: [ACTION_OPTION] };
  const { quotes } = verdictStrings(decision("deny"), [redone]);
  assert.doesNotMatch(quote(quotes[0]!, {}).markup, /Refused then/);
  assert.deepEqual(translatable([], [redone], [decision("deny")]), ["原文: leave as is"]);
});

test("the translation of each option is redacted separately: a quote in the neighbouring one does not get in the way", () => {
  const translations = { "原文: new names alongside": 'one "and', "原文: write to [email]": 'password="+abc1hunter' };
  assert.doesNotMatch(shown("deny", translations), /abc1hunter/);
});
