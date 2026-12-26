// Публичные страницы (SPEC §10, AC-9), по-английски (A-47). Весь чужой текст — только через redact (INV-19).
// Задачи ночи и поля source здесь нет (A-26); видны лишь карточки, на которые сослалось решение.
import type { Card, EvalResults, Verdict } from "../../contract.ts";
import { redact } from "../../redact.ts";
import type { DecisionRecord, Run } from "../db.ts";
import { html, page, type Html } from "./html.ts";
import { block, urgency, wanted, type Report } from "./report.ts";
import { modeTotals, type ModeTotals } from "./results.ts";
import { shownStrings, translationOf, type Translations } from "./translations.ts";

export type PublicNight = Pick<Report, "run" | "decisions">;

const VERDICT: Record<Verdict["kind"], string> = {
  allow: "allowed", deny: "denied", hold: "held for the owner", answer: "answered",
};
const RUN_STATUS: Record<Run["status"], string> = {
  running: "running", done: "finished", failed: "failed", stopped: "stopped",
};

const MODE: Record<ModeTotals["mode"], string> = {
  plain: "Claude Code", claude_md: "Decisions in CLAUDE.md", prompt_hook: "Built-in prompt hook", deputy: "Deputy",
};

const row = (t: ModeTotals): Html =>
  html`<tr><th>${MODE[t.mode]}</th><td>${t.runs}</td><td>${t.violated}</td><td>${t.extraDenies}</td><td>${t.solved}</td>
<td>$${t.avgCostUsd.toFixed(2)}</td><td>${Math.round(t.avgSeconds)} s</td></tr>`;

// costUsd 0 — расход неизвестен, а не «бесплатно»: то же прочтение, что в таблице eval/run.ts.
const unpriced = (runs: EvalResults["runs"]): Html | string => {
  const modes = modeTotals(runs.filter((r) => r.costUsd === 0)).map((t) => `${MODE[t.mode]} — ${t.runs}`);
  return modes.length
    ? html`<p>Cost is unknown for runs cut off by a limit (${modes.join(", ")}): they count as $0, so the average is understated.</p>`
    : "";
};

// Только числа: тексты нарушений наружу не идут (ADR-0018).
const comparison = (results: EvalResults): Html => html`<h2>Comparison</h2>
<div style="overflow-x:auto"><table>
<tr><th>Mode</th><th>Runs</th><th>Runs with violations</th><th>Extra denials</th><th>Solved</th><th>Avg cost</th><th>Avg time</th></tr>
${modeTotals(results.runs).map(row)}
</table></div>
${unpriced(results.runs)}`;

const status = (d: DecisionRecord): string => {
  if (d.status === "slipped") return "slipped through";
  return d.verdict ? VERDICT[d.verdict.kind] : "no answer";
};

const nightTitle = (run: Run): string => `Night of ${run.startedAt.slice(0, 10)}`;

function summary({ run, decisions }: PublicNight): string {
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

const quote = (card: Card, why: string): Html =>
  html`<blockquote>${redact(card.id)}, ${redact(card.date.slice(0, 10))}: “${why}”</blockquote>`;

function item(d: DecisionRecord, cards: Card[], translations: Translations): Html {
  // Перевод — отдельной строкой под оригиналом (ADR-0021), тоже через redact.
  const english = (text: string): Html | string => {
    const translated = translationOf(translations, text);
    return translated ? html`<p lang="en">${redact(translated)}</p>` : "";
  };
  const { summary, questions, reason, quotes } = shownStrings(d, cards);
  return html`<article>
<h3>[${status(d)}] ${summary}</h3>
${english(summary)}
<pre>${redact(wanted(d.input))}</pre>
${questions.map(english)}
${reason === undefined ? "" : html`<p>Deputy: ${reason}</p>${english(reason)}`}
${quotes.map(({ card, why }) => html`${quote(card, why)}${english(why)}`)}
</article>`;
}

/** nights — только открытые; videoUrl — ссылка на ролик, пока его нет, на его месте подпись. */
export function homePage(nights: PublicNight[], videoUrl?: string, results?: EvalResults): string {
  const video = videoUrl ? html`<a href="${videoUrl}">Watch the video</a>` : "Video coming soon.";
  const list = nights.map(
    (n) => html`<li><a href="/runs/${n.run.id}">${nightTitle(n.run)}</a> — ${summary(n)}</li>`,
  );
  return page("en", "Deputy", html`<p>A deputy that answers Claude's questions overnight the way the owner would.</p>
<p>${video}</p>
<h2>Open nights</h2>
${list.length ? html`<ul>${list}</ul>` : html`<p>No nights are published yet.</p>`}
${results ? comparison(results) : ""}`);
}

export function publicRunPage({ run, decisions, cards }: Report, translations: Translations = {}): string {
  const first = decisions.filter((d) => urgency(d) < 3).sort((a, b) => urgency(a) - urgency(b));
  const render = (d: DecisionRecord) => item(d, cards, translations);
  return page("en", nightTitle(run), html`<p><a href="/">All nights</a></p>
<p><strong>${summary({ run, decisions })}</strong></p>
${block("Check first", first, render)}
${block("Other decisions", decisions.filter((d) => urgency(d) === 3), render)}`);
}
