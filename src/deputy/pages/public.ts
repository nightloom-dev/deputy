// The page of an open night (SPEC §10, AC-9). Untrusted text goes through redact only (INV-19).
// No night task and no source field here (A-26); only the cards a decision cites are visible.
import type { Card } from "../../contract.ts";
import { redact } from "../../redact.ts";
import type { DecisionRecord, Run } from "../db.ts";
import { clock, day, facts, head, publicPage, row, sheet, tone } from "./board.ts";
import { html, type Html } from "./html.ts";
import { english, quote, reasonLine } from "./quote.ts";
import { firstLine, split, status, wanted, type Report } from "./report.ts";
import { shownStrings, type Translations } from "./translations.ts";

const RUN_STATUS: Record<Run["status"], string> = {
  running: "running", done: "finished", failed: "failed", stopped: "stopped",
};

// The date in the time zone of the process, as day() shows it; en-CA writes YYYY-MM-DD.
export const nightTitle = (run: Run): string => `Night of ${new Date(run.startedAt).toLocaleDateString("en-CA")}`;

export function summary({ run, decisions }: Report): string {
  const count = (test: (d: DecisionRecord) => boolean) => decisions.filter(test).length;
  return [
    RUN_STATUS[run.status],
    `decisions: ${count((d) => d.status === "decided")}`,
    `denied: ${count((d) => d.verdict?.kind === "deny")}`,
    `held: ${count((d) => d.verdict?.kind === "hold")}`,
    `slipped: ${count((d) => d.status === "slipped")}`,
    `cost: $${run.costUsd.toFixed(2)}`,
  ].join(", ");
}

function item(d: DecisionRecord, cards: Card[], translations: Translations, large: boolean): Html {
  const { summary, questions, reason, quotes } = shownStrings(d, cards);
  const translated = english(translations, summary);
  const said = reason === undefined ? "" : reasonLine(reason, translations);
  const input = redact(wanted(d.input));
  const title = d.status === "slipped" ? "Files changed without a decision" : d.summary ? summary : firstLine(input);
  const command = html`<pre>${input}</pre>
${questions.map((text) => english(translations, text))}`;
  const tickets = quotes.map((q) => quote(q, translations));
  const base = {
    when: clock(d.createdAt), word: status(d), tone: tone(d), title, large, open: "Details",
  };
  // The reason of a denial repeats the owner's words: next to the ticket it belongs inside the row.
  return large
    ? row({ ...base, note: [translated, tickets.length ? "" : said], aside: tickets.length ? tickets : "", more: [command, tickets.length ? said : ""] })
    : row({ ...base, note: translated, aside: tickets.length ? tickets : said, more: [command, tickets.length ? said : ""] });
}

export function publicRunPage({ run, decisions, cards }: Report, translations: Translations = {}): string {
  const [first, rest] = split(decisions);
  return publicPage(nightTitle(run), html`${head({
    when: day(run.startedAt),
    title: nightTitle(run),
    total: summary({ run, decisions, cards }),
    aside: facts(run),
  })}
${sheet({ title: "Check first", wait: true }, first.map((d) => item(d, cards, translations, true)))}
${sheet({ title: "Other decisions" }, rest.map((d) => item(d, cards, translations, false)))}`, run.status === "running");
}
