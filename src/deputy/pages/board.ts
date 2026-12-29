// Табло (дизайн-система Naezo, 29.12): заголовок страницы, лист со строками, плашка и слова владельца.
import type { Verdict } from "../../contract.ts";
import type { DecisionRecord, Run } from "../db.ts";
import { html, page, type Html, type Value } from "./html.ts";

type Lang = "ru" | "en";

/** Время и день — в часовом поясе процесса (TZ). */
export const clock = (iso: string): Html => {
  const at = new Date(iso);
  return html`<time datetime="${iso}">${at.toTimeString().slice(0, 5)}</time>`;
};
export const day = (iso: string, lang: Lang): Html => {
  const at = new Date(iso);
  const locale = lang === "ru" ? "ru" : "en-GB";
  const date = at.toLocaleDateString(locale, { day: "numeric", month: "short" }).replace(".", "");
  return html`${date} <small>${at.toLocaleDateString(locale, { weekday: "long" })}</small>`;
};

/** Цвет — факт: чёрный — запрет, жёлтый ждёт владельца, красный — прошло мимо. */
const TONE: Record<Verdict["kind"], string> = { allow: "through", answer: "through", deny: "no", hold: "held" };
export const tone = (d: Pick<DecisionRecord, "status" | "verdict">): string => {
  if (d.status === "slipped") return "past";
  return d.verdict ? TONE[d.verdict.kind] : "held";
};
export const plate = (word: string, color: string): Html => html`<span class="plate ${color}">${word}</span>`;

const PUNCHES = 5;
/** Билет со словами владельца. Дырка — карточка сработала; больше пяти не рисуем. */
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

/** Лист; wait — жёлтый: ждёт решения владельца. Пустой лист не рисуется. */
export const sheet = ({ title, wait }: { title: string; wait?: boolean }, rows: Html[]): Html | string =>
  rows.length
    ? html`<section class="sheet"${wait ? html` data-surface="wait"` : ""}>
<div class="top"><h2>${title}</h2></div>
<div class="rows">${rows}</div>
</section>`
    : "";

const chevron = (go: Html | string): Html =>
  html`<svg${go} width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M5 8l5 5 5-5"/></svg>`;
/** Стрелка строки, которая ведёт дальше; у раскрывающейся — вниз. */
export const GO = chevron(html` class="go"`);
const DOWN = chevron("");

/** Строка решения. more раскрывается нажатием на строку; actions в разметке раньше него: Tab сначала на кнопки. */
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
    : html`<span class="meter"><span style="width:${Math.min(100, Math.round(share * 100))}%"></span></span>`
}</div>`;

/** Сколько ночь шла и стоила — против своих лимитов. */
export function facts(run: Run, words: { ran: string; cost: string; hours: string; of: string }): Html {
  const end = run.finishedAt ?? new Date().toISOString();
  const hours = (Date.parse(end) - Date.parse(run.startedAt)) / 3_600_000;
  const { maxBudgetUsd, maxHours } = run.limits;
  return html`<dl class="facts">
${part(words.ran, html`${clock(run.startedAt)} – ${run.finishedAt ? clock(run.finishedAt) : "…"}`)}
${part(words.cost, `$${run.costUsd.toFixed(2)} ${words.of} $${maxBudgetUsd}`, run.costUsd / maxBudgetUsd)}
${part(words.hours, `${hours.toFixed(1)} ${words.of} ${maxHours}`, hours / maxHours)}
</dl>`;
}

/** Закрытая страница; running — идущая ночь: тёмная тема и огонёк в шапке. */
export const adminPage = (title: string, body: Html, { current, running }: { current?: string; running?: Run } = {}): string =>
  page({
    lang: "ru", title, current, night: Boolean(running),
    nav: [["/runs", "Новая ночь"], ["/", "Отчёт"], ["/cards", "Карточки"]],
    ...(running && { lamp: html`<a class="lamp" href="/runs/${running.id}"><span>Claude работает с ${clock(running.startedAt)}</span></a>` }),
  }, body);

export const publicPage = (title: string, body: Html, night = false): string =>
  page({ lang: "en", title, night, nav: [["/#try", "Try it"], ["/#nights", "Open nights"]] }, body);
