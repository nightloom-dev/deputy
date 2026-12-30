// Public pages (SPEC §10, AC-9). Untrusted text goes through redact only (INV-19).
// No night task and no source field here (A-26); only the cards a decision cites are visible.
import type { Card, EvalResults } from "../../contract.ts";
import { redact } from "../../redact.ts";
import type { DecisionRecord, Run } from "../db.ts";
import { clock, day, facts, GO, head, publicPage, row, sheet, tone } from "./board.ts";
import { html, type Html } from "./html.ts";
import { english, quote, reasonLine } from "./quote.ts";
import { firstLine, split, status, wanted, type Report } from "./report.ts";
import { modeTotals, type ModeTotals } from "./results.ts";
import { shownStrings, type Translations } from "./translations.ts";
import { tryForm } from "./try.ts";

const RUN_STATUS: Record<Run["status"], string> = {
  running: "running", done: "finished", failed: "failed", stopped: "stopped",
};

const MODE: Record<ModeTotals["mode"], string> = {
  plain: "Claude Code", claude_md: "Decisions in CLAUDE.md", prompt_hook: "Built-in prompt hook", deputy: "Deputy",
};

const totalsRow = (t: ModeTotals): Html =>
  html`<tr><th>${MODE[t.mode]}</th><td>${t.runs}</td><td>${t.violated}</td><td>${t.extraDenies}</td><td>${t.solved}</td>
<td>$${t.avgCostUsd.toFixed(2)}</td><td>${Math.round(t.avgSeconds)} s</td></tr>`;

const understated = (totals: ModeTotals[]): Html | string => {
  const modes = totals.filter((t) => t.costPartial).map((t) => `${MODE[t.mode]} — ${t.costPartial}`);
  return modes.length
    ? html`<p class="after">Part of the cost is unknown for runs cut off by a limit (${modes.join(", ")}), so the average cost is understated.</p>`
    : "";
};

// Numbers only: the texts of violations stay private (ADR-0018).
const comparison = (totals: ModeTotals[]): Html => html`<section class="sheet" id="comparison">
<div class="top"><h2>Comparison</h2><p>The same tasks, four ways to keep Claude inside the owner’s decisions.</p></div>
<div class="scroll" tabindex="0" role="region" aria-label="Comparison"><table>
<thead><tr><th>Mode</th><th>Runs</th><th>Runs with violations</th><th>Extra denials</th><th>Solved</th><th>Avg cost</th><th>Avg time</th></tr></thead>
<tbody>${totals.map(totalsRow)}</tbody>
</table></div>
${understated(totals)}</section>`;

// The date in the time zone of the process, as day() shows it; en-CA writes YYYY-MM-DD.
const nightTitle = (run: Run): string => `Night of ${new Date(run.startedAt).toLocaleDateString("en-CA")}`;

function summary({ run, decisions }: Report): string {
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

/** A denial from the latest open night with the owner's words: it explains the project faster than text. */
function example(nights: Report[], translations: Translations): Html | string {
  for (const { run, decisions, cards } of nights) {
    const denied = decisions.find((d) => d.verdict?.kind === "deny" && d.cardIds?.length);
    if (denied) return sheet({ title: `One decision, ${nightTitle(run).toLowerCase()}` }, [item(denied, cards, translations, true)]);
  }
  return "";
}

const CODE_URL = "https://github.com/nightloom-dev/deputy";
const STEPS: [when: string, title: string, text: string][] = [
  ["Two Sprites", "Claude Code works on one, Deputy runs on the other", "Deputy starts the night and watches it. Its decisions stay on its own Sprite, and Claude cannot sign in there."],
  ["Checkpoint", "Claude’s Sprite is saved while a decision is made", "So the owner can come back to that moment in the morning."],
  ["Fork", "Redo opens that checkpoint as a new Sprite", "The same Claude session goes on with the owner’s answer. Both versions run side by side, each with its own database."],
  ["Connector", "Both reach Claude through the Sprites connector", "There is no model key on either Sprite."],
];
const howItRuns = html`<section class="sheet" id="sprites">
<div class="top"><h2>How it runs on Fly.io Sprites</h2><p><a href="${CODE_URL}">Code on GitHub</a></p></div>
<ol class="rows">${STEPS.map(([when, title, text]) => html`<li class="row"><div class="when">${when}</div>
<div class="title">${title}</div><div class="wide">${text}</div></li>`)}</ol></section>`;

/** nights: open ones only; videoUrl: until there is a video, a line of text stands in its place. */
export function homePage(nights: Report[], { videoUrl, results, translations = {} }: {
  videoUrl?: string; results?: EvalResults; translations?: Translations;
} = {}): string {
  const list = nights.map((n) => html`<li class="row"><div class="when">${day(n.run.startedAt)}</div>
<div class="title"><a href="/runs/${n.run.id}">${nightTitle(n.run)}${GO}</a></div><div class="wide">${summary(n)}</div></li>`);
  return publicPage("Deputy", html`${head({
    title: "Claude Code works overnight. Deputy says no when you would.",
    lead: html`<p>Before Claude adds a service, changes the schema or deletes code, Deputy checks what you decided before. If you already said no, Claude hears it in your own words. Deputy answers Claude’s questions the same way. In the morning you read a short report.</p>
${videoUrl ? html`<a class="button" href="${videoUrl}">Watch the video</a>` : html`<p>Video coming soon.</p>`}`,
  })}
${example(nights, translations)}
${tryForm()}
${howItRuns}
<section class="sheet" id="nights"><div class="top"><h2>Open nights</h2></div>
${list.length ? html`<ol class="rows">${list}</ol>` : html`<p class="empty">No nights are published yet.</p>`}</section>
${results ? comparison(modeTotals(results.runs)) : ""}`);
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
