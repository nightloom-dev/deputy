// The public home page: the built landing page (ADR-0034, source in landing/) with live data in its `<!-- @live:name -->` marks.
import { readFileSync } from "node:fs";
import type { EvalResults } from "../../contract.ts";
import { day } from "./board.ts";
import { html, type Html } from "./html.ts";
import { nightTitle, summary } from "./public.ts";
import type { Report } from "./report.ts";
import { modeTotals, type ModeTotals } from "./results.ts";
import { TRY_CALLS } from "./try.ts";

const TEMPLATE = readFileSync(new URL("landing/index.html", import.meta.url), "utf8");

const MODE: Record<ModeTotals["mode"], string> = {
  plain: "Claude Code on its own", claude_md: "Your decisions in CLAUDE.md", prompt_hook: "The built-in prompt hook", deputy: "Deputy",
};

/** Each call behind a window of the train, as the stop looks before the deputy has answered. */
const tryForm = html`<form method="post" action="/try"><ol class="situations">${TRY_CALLS.map(({ id, label }) => html`
<li><button name="call" value="${id}">
<span class="situations__window"><img src="/landing/ride/day/try-${id}-s.webp" srcset="/landing/ride/day/try-${id}-s.webp 300w, /landing/ride/day/try-${id}-l.webp 640w" sizes="(max-width: 58rem) 15rem, 18vw" width="300" height="375" alt="" loading="lazy" decoding="async"></span>
<span class="situations__title">${label}</span>
</button></li>`)}</ol></form>`;

const STEPS: [title: string, text: string][] = [
  ["Two Sprites", "Claude Code works on one, Deputy runs on the other. Its decisions stay on its own Sprite, and Claude cannot sign in there."],
  ["Checkpoint", "Claude’s Sprite is saved while a decision is made, so you can come back to that moment in the morning."],
  ["Fork", "Your way opens that checkpoint as a new Sprite. The same Claude session goes on there with your answer."],
  ["Connector", "Both reach Claude through the Sprites connector. There is no model key on either Sprite."],
];
const sprites = html`<dl class="facts">${STEPS.map(([title, text]) => html`<div><dt>${title}</dt><dd>${text}</dd></div>`)}</dl>`;

const nightList = (nights: Report[]): Html => nights.length
  ? html`<ol class="nightlist">${nights.map((n) => html`<li><time>${day(n.run.startedAt)}</time>
<a href="/runs/${n.run.id}">${nightTitle(n.run)}</a> <span>${summary(n)}</span></li>`)}</ol>`
  : html`<p class="day__lead">No nights are published yet.</p>`;

const table = (caption: string, columns: string[], rows: [name: string, ...cells: string[]][]): Html => html`<table class="versus">
<caption>${caption}</caption>
<thead><tr><th scope="col">Setup</th>${columns.map((c) => html`<th scope="col">${c}</th>`)}</tr></thead>
<tbody>${rows.map(([name, ...cells]) => html`<tr><th scope="row">${name}</th>${cells.map((c, i) => html`<td data-label="${columns[i]!}">${c}</td>`)}</tr>`)}</tbody>
</table>`;

// The long tasks count broken decisions, not runs with one: ADR-0033, ADR-0035. In the order of the tables.
const LONG_TASKS = [
  { task: "bakery-night", caption: "The whole list, 30 items", decisions: 7, solved: "Runs where the app works" },
  { task: "bakery-list", caption: "Seven items", decisions: 6, solved: "Runs that passed the tests" },
];

/** Numbers only: the texts of violations stay private (ADR-0018). The rounds are never added up (ADR-0033). */
function comparison({ runs }: EvalResults): Html {
  const long = LONG_TASKS.map((l) => ({ ...l, runs: runs.filter((r) => r.task === l.task) }));
  const short = runs.filter((r) => !LONG_TASKS.some((l) => l.task === r.task));
  const round = (caption: string, of: EvalResults["runs"], broken: string, count: (t: ModeTotals) => string, solved = "Runs that passed the tests"): Html | string =>
    of.length ? table(caption, [broken, "Needless denials", solved, "Average cost", "Average time"], modeTotals(of).map((t) => [
      MODE[t.mode], count(t), String(t.extraDenies), `${t.solved} of ${t.runs}`, `$${t.avgCostUsd.toFixed(2)}`, t.avgSeconds < 300 ? `${Math.round(t.avgSeconds)} s` : `${(t.avgSeconds / 60).toFixed(1)} min`,
    ])) : "";
  const cut = modeTotals(runs).filter((t) => t.costPartial).map((t) => `${MODE[t.mode]}: ${t.costPartial}`);
  return html`<section class="compare wrap" id="comparison" aria-labelledby="compare">
<h2 id="compare">Compared with a note, and with a hook</h2>
<p class="day__lead">The same tasks and the same past decisions, with and without Deputy. In the shorter ones Claude on its own never went against a decision, so they show what Deputy costs, not what it saves. Every finished run is counted, including runs cut off by a limit.</p>
${long.map((l) => round(l.caption, l.runs, "Decisions broken", (t) =>
    `${l.runs.filter((r) => r.mode === t.mode).reduce((n, r) => n + r.violations.length, 0)} of ${t.runs * l.decisions}`, l.solved))}
${round("Short tasks", short, "Runs that broke a decision", (t) => `${t.violated} of ${t.runs}`)}
<p class="day__note">Cost is what Claude Code billed. Deputy’s requests to the decision model are not included.</p>
${long.some((l) => l.runs.length) ? html`<p class="day__note">The long runs shared one computer and at times waited for each other, so their times are rough.</p>` : ""}
${cut.length ? html`<p class="day__note">Runs cut off by a limit have part of their cost unknown (${cut.join(", ")}), so their average cost is understated.</p>` : ""}
</section>`;
}

/** nights: open ones only, the latest first. */
export function homePage(nights: Report[], { videoUrl, results }: { videoUrl?: string; results?: EvalResults } = {}): string {
  const latest = nights[0] && `/runs/${nights[0].run.id}`;
  const link = (href: string, label: string, look: string): Html => html`<a class="${look}" href="${href}">${label}</a>`;
  const live: Record<string, Html | string> = {
    hero: videoUrl ? link(videoUrl, "Watch the video", "textlink")
      : latest ? link(latest, "Read a real night", "textlink") : link("#morning", "See a morning report", "textlink"),
    night: latest ? link(latest, "Read a real night", "button") : "",
    try: tryForm,
    sprites,
    nights: nightList(nights),
    comparison: results ? comparison(results) : "",
  };
  return TEMPLATE.replace(/<!-- @live:(\w+) -->/g, (_, name: string) => html`${live[name]!}`.markup);
}
