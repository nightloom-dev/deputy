// The departures board (Deputy design system): page head, sheet of rows, plate and the owner's words.
import type { Verdict } from "../../contract.ts";
import type { DecisionRecord, Run } from "../db.ts";
import { html, page, type Html, type Value } from "./html.ts";

/** Time and day are in the time zone of the process (TZ). */
export const clock = (iso: string): Html => {
  const at = new Date(iso);
  return html`<time datetime="${iso}">${at.toTimeString().slice(0, 5)}</time>`;
};
export const day = (iso: string): Html => {
  const at = new Date(iso);
  const date = at.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return html`${date} <small>${at.toLocaleDateString("en-GB", { weekday: "long" })}</small>`;
};

/** Colour is a fact: black is a denial, yellow waits for the owner, red got past Deputy. */
const TONE: Record<Verdict["kind"], string> = { allow: "through", answer: "through", deny: "no", hold: "held" };
export const tone = (d: Pick<DecisionRecord, "status" | "verdict">): string => {
  if (d.status === "slipped") return "past";
  return d.verdict ? TONE[d.verdict.kind] : "held";
};
export const plate = (word: string, color: string): Html => html`<span class="plate ${color}">${word}</span>`;

const PUNCHES = 5;
/** A ticket with the owner's words. One punch per use of the card, five at most. */
export function slip(words: string, { from, uses = 1, big }: { from?: string; uses?: number; big?: boolean } = {}): Html {
  const holes = Math.min(uses, PUNCHES);
  const punched = html`<svg width="${holes * 13}" height="12" aria-hidden="true">${Array.from(
    { length: holes },
    (_, i) => html`<path d="M${i * 13} 0h4a6 6 0 0 1 0 12h-4z"/>`,
  )}</svg>`;
  return html`<blockquote class="slip${big ? " big" : ""}">${
    from ? html`<span class="from">${from}<span class="away">: </span></span>` : ""
  }<span class="words">“${words}”</span>${holes ? punched : ""}</blockquote>`;
}

export const head = ({ when, title, lead, total, aside }: Record<"title", Value> & {
  when?: Value; lead?: Value; total?: Value; aside?: Value;
}): Html => html`<div class="head">${when ? html`<div class="when">${when}</div>` : ""}
<div class="what"><h1>${title}</h1>
${lead ? html`<div class="lead">${lead}</div>` : ""}
${total ? html`<p class="total">${total}</p>` : ""}</div>
${aside ? html`<div class="aside">${aside}</div>` : ""}</div>`;

/** A sheet; wait: yellow, waits for the owner. An empty sheet is not drawn. */
export const sheet = ({ title, wait }: { title: string; wait?: boolean }, rows: Html[]): Html | string =>
  rows.length
    ? html`<section class="sheet"${wait ? html` data-surface="wait"` : ""}>
<div class="top"><h2>${title}</h2></div>
<div class="rows">${rows}</div>
</section>`
    : "";

const chevron = (go: Html | string): Html =>
  html`<svg${go} width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M5 8l5 5 5-5"/></svg>`;
/** The arrow of a row that leads on; rows that open have it pointing down. */
export const GO = chevron(html` class="go"`);
export const DOWN = chevron("");

/** A decision row. Clicking the row opens more; actions come first in the markup so Tab reaches the buttons first. */
export const row = (r: {
  id?: string; when: Value; word: string; tone: string; title: Value; large?: boolean;
  note?: Value; aside?: Value; actions?: Value; more?: Value; open?: string;
}): Html => html`<article class="row${r.large ? " large" : ""}"${r.id ? html` id="${r.id}"` : ""}>
<div class="when">${r.when}</div>
<h3 class="title"><span class="away">[${r.word}] </span>${r.title}${r.more ? DOWN : ""}</h3>
<div class="how" aria-hidden="true">${plate(r.word, r.tone)}</div>
${r.note ? html`<div class="note">${r.note}</div>` : ""}
${r.aside ? html`<div class="aside">${r.aside}</div>` : ""}
${r.actions ? html`<div class="actions">${r.actions}</div>` : ""}
${r.more ? html`<details><summary><span class="away">${r.open ?? ""}</span></summary><div class="more">${r.more}</div></details>` : ""}
</article>`;

export const notice = (title: string, body?: Value, bad = false): Html =>
  html`<div class="notice${bad ? " bad" : ""}"><p><b>${title}</b></p>${body ?? ""}</div>`;

const part = (label: string, value: Value, share?: number): Html => html`<div><dt>${label}</dt><dd>${value}</dd>${
  share === undefined
    ? ""
    : html`<dd class="meter" aria-hidden="true"><span style="width:${Math.min(100, Math.round(share * 100))}%"></span></dd>`
}</div>`;

/** How long the night ran and what it cost, against its limits. */
export function facts(run: Run): Html {
  const end = run.finishedAt ?? new Date().toISOString();
  const hours = (Date.parse(end) - Date.parse(run.startedAt)) / 3_600_000;
  const { maxBudgetUsd, maxHours } = run.limits;
  return html`<dl class="facts">
${part("Ran", html`${clock(run.startedAt)} – ${run.finishedAt ? clock(run.finishedAt) : "…"}`)}
${part("Cost", `$${run.costUsd.toFixed(2)} of $${maxBudgetUsd}`, run.costUsd / maxBudgetUsd)}
${part("Hours", `${hours.toFixed(1)} of ${maxHours}`, hours / maxHours)}
</dl>`;
}

/** A private page; running: the night in progress, dark theme and the light in the header. */
export const adminPage = (title: string, body: Html, { current, running }: { current?: string; running?: Run } = {}): string =>
  page({
    title, current, night: Boolean(running),
    nav: [["/runs", "Tonight"], ["/", "Report"], ["/cards", "Cards"]],
    ...(running && { lamp: html`<a class="lamp" href="/runs/${running.id}"><span>Claude working since ${clock(running.startedAt)}</span></a>` }),
  }, body);

export const publicPage = (title: string, body: Html, night = false): string =>
  page({ title, night, nav: [["/#try", "Try it"], ["/#nights", "Open nights"]] }, body);
