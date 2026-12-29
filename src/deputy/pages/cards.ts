// Карточки на admin (SPEC §10, §14): что помнит заместитель, сколько раз это сработало, «Выключить».
import type { Card, Category } from "../../contract.ts";
import type { DecisionRecord, Run } from "../db.ts";
import { adminPage, head, plate, slip } from "./board.ts";
import { html, ruDate, type Html } from "./html.ts";

const CATEGORY: Record<Category, string> = {
  dependency: "зависимость", service: "сервис", schema: "схема данных", public_api: "публичный API",
  delete: "удаление", irreversible: "необратимое", question: "вопрос", other: "другое",
};

// chosen null — известно только, что владелец отверг.
const KINDS: Record<string, { label: string; has: (card: Card) => boolean }> = {
  all: { label: "Все", has: () => true },
  no: { label: "Отказы", has: (c) => c.active && c.chosen === null },
  yes: { label: "Выбор", has: (c) => c.active && c.chosen !== null },
  off: { label: "Выключенные", has: (c) => !c.active },
};

const kind = (card: Card): Html => {
  if (!card.active) return plate("выключена", "through");
  return card.chosen === null ? plate("вы отказались", "no") : plate("вы выбрали", "through");
};

const item = (card: Card, used: number): Html => html`<article class="row card">
<div class="when">${ruDate(card.date).slice(0, 5)}</div>
<div class="title">${slip(card.why, { uses: used })}</div>
<div class="how">${kind(card)}</div>
<div class="aside"><div><h2><span class="away">[${card.active ? "включена" : "выключена"}] </span>${card.question}</h2>
<p>${card.id}, ${CATEGORY[card.category]}, ${ruDate(card.date)}. Сработала раз: ${used}</p></div>
${card.active ? html`<form method="post" action="/cards/${card.id}/disable">
<button class="plain">Выключить</button></form>` : ""}</div>
</article>`;

export type CardQuery = { q?: string; show?: string };

/** Карточка сработала столько раз, на сколько решений она сослалась. */
export function cardsPage(cards: Card[], decisions: DecisionRecord[], { q = "", show = "all" }: CardQuery = {}, running?: Run): string {
  const words = q.trim().toLowerCase();
  const found = cards
    .filter((c) => `${c.id} ${c.question} ${c.why} ${c.chosen ?? ""}`.toLowerCase().includes(words))
    .sort((a, b) => b.date.localeCompare(a.date));
  const current = Object.hasOwn(KINDS, show) ? show : "all";
  const shown = found.filter(KINDS[current]!.has);
  const link = (key: string): string => `/cards?${new URLSearchParams({ ...(words && { q: q.trim() }), show: key })}`;
  const filters = Object.entries(KINDS).map(([key, { label, has }]) => html`<a href="${link(key)}"${
    key === current ? html` aria-current="true"` : ""}>${label} <span>${found.filter(has).length}</span></a>`);
  const list = shown.length
    ? shown.map((c) => item(c, decisions.filter((d) => d.cardIds?.includes(c.id)).length))
    : html`<p class="empty">Таких карточек нет. <a href="/cards">Показать все</a></p>`;
  return adminPage("Карточки", html`${head({
    title: "Ваши карточки",
    lead: "То, что вы уже решали, вашими словами. Без такой карточки заместитель ничего не запрещает.",
  })}
${cards.length ? html`<section class="sheet"><div class="top">
<form class="search" action="/cards" role="search"><input type="search" name="q" value="${q.trim()}" aria-label="Искать по карточкам" placeholder="Искать по карточкам">
<input type="hidden" name="show" value="${current}"><button class="quiet">Найти</button></form>
<div class="options" role="group" aria-label="Какие карточки">${filters}</div></div>
<div class="rows">${list}</div></section>` : html`<p class="empty">Карточек ещё нет.</p>`}`, { current: "/cards", running });
}
