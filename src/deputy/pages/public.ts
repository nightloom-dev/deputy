// Публичные страницы (SPEC §10, AC-9), по-английски (A-47). Весь чужой текст — только через redact (INV-19).
// Задачи ночи и поля source здесь нет (A-26); видны лишь карточки, на которые сослалось решение.
import type { Card, EvalResults } from "../../contract.ts";
import { redact } from "../../redact.ts";
import type { DecisionRecord, Run } from "../db.ts";
import { clock, day, facts, GO, head, publicPage, row, sheet, tone } from "./board.ts";
import { html, type Html } from "./html.ts";
import { english, quote, reasonLine, VERDICT } from "./quote.ts";
import { split, wanted, type Report } from "./report.ts";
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

// Только числа: тексты нарушений наружу не идут (ADR-0018).
const comparison = (totals: ModeTotals[]): Html => html`<section class="sheet" id="comparison">
<div class="top"><h2>Comparison</h2><p>The same tasks, four ways to keep Claude inside the owner’s decisions.</p></div>
<div class="scroll" tabindex="0" role="region" aria-label="Comparison"><table>
<thead><tr><th>Mode</th><th>Runs</th><th>Runs with violations</th><th>Extra denials</th><th>Solved</th><th>Avg cost</th><th>Avg time</th></tr></thead>
<tbody>${totals.map(totalsRow)}</tbody>
</table></div>
${understated(totals)}</section>`;

const status = (d: DecisionRecord): string => {
  if (d.status === "slipped") return "slipped through";
  return d.verdict ? VERDICT[d.verdict.kind] : "no answer";
};

const nightTitle = (run: Run): string => `Night of ${run.startedAt.slice(0, 10)}`;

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
  const title = d.status === "slipped" ? "Files changed without a decision" : d.summary === null ? input : summary;
  const command = html`${title === input ? "" : html`<pre>${input}</pre>`}
${questions.map((text) => english(translations, text))}`;
  const tickets = quotes.map((q) => quote(q, translations));
  const base = {
    when: clock(d.createdAt), word: status(d), tone: tone(d), title, large, open: "Details",
  };
  // Причина запрета повторяет слова владельца: рядом с билетом ей место внутри строки.
  return large
    ? row({ ...base, note: [translated, command, tickets.length ? "" : said], ...(tickets.length && { aside: tickets, more: said }) })
    : row({ ...base, note: translated, aside: tickets.length ? tickets : said, more: [command, tickets.length ? said : ""] });
}

/** Запрет из последней открытой ночи со словами владельца: на главной он объясняет проект быстрее текста. */
function example(nights: Report[], translations: Translations): Html | string {
  for (const { decisions, cards } of nights) {
    const denied = decisions.find((d) => d.verdict?.kind === "deny" && d.cardIds?.length);
    if (denied) return sheet({ title: "One decision from a real night" }, [item(denied, cards, translations, true)]);
  }
  return "";
}

/** nights — только открытые; videoUrl — ссылка на ролик, пока его нет, на его месте подпись. */
export function homePage(nights: Report[], { videoUrl, results, translations = {} }: {
  videoUrl?: string; results?: EvalResults; translations?: Translations;
} = {}): string {
  const list = nights.map((n) => html`<li class="row"><div class="when">${day(n.run.startedAt, "en")}</div>
<div class="title"><a href="/runs/${n.run.id}">${nightTitle(n.run)}${GO}</a></div><div class="wide">${summary(n)}</div></li>`);
  return publicPage("Deputy", html`${head({
    title: "Deputy answers Claude’s questions overnight the way you would.",
    lead: html`<p>Claude Code works while you sleep. Before each expensive step Deputy checks what you decided before and answers in your own words. In the morning you read a short report.</p>
${videoUrl ? html`<a class="button" href="${videoUrl}">Watch the video</a>` : html`<p>Video coming soon.</p>`}`,
  })}
${example(nights, translations)}
${tryForm()}
<section class="sheet" id="nights"><div class="top"><h2>Open nights</h2></div>
${list.length ? html`<ol class="rows">${list}</ol>` : html`<p class="empty">No nights are published yet.</p>`}</section>
${results ? comparison(modeTotals(results.runs)) : ""}`);
}

export function publicRunPage({ run, decisions, cards }: Report, translations: Translations = {}): string {
  const [first, rest] = split(decisions);
  return publicPage(nightTitle(run), html`${head({
    when: day(run.startedAt, "en"),
    title: nightTitle(run),
    total: summary({ run, decisions, cards }),
    aside: facts(run, { ran: "Ran", cost: "Cost", hours: "Hours", of: "of" }),
  })}
${sheet({ title: "Check first", wait: true }, first.map((d) => item(d, cards, translations, true)))}
${sheet({ title: "Other decisions" }, rest.map((d) => item(d, cards, translations, false)))}`, run.status === "running");
}
