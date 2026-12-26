// Карточки на admin (SPEC §10, §14): что помнит заместитель, сколько раз это сработало, «Выключить».
import type { Card, Category } from "../../contract.ts";
import type { DecisionRecord } from "../db.ts";
import { html, page, ruDate, type Html } from "./html.ts";

const CATEGORY: Record<Category, string> = {
  dependency: "зависимость", service: "сервис", schema: "схема данных", public_api: "публичный API",
  delete: "удаление", irreversible: "необратимое", question: "вопрос", other: "другое",
};

function item(card: Card, used: number): Html {
  const disable = html`<form method="post" action="/cards/${card.id}/disable">
<button>Выключить</button></form>`;
  return html`<article>
<h2>[${card.active ? "включена" : "выключена"}] ${card.question}</h2>
<p>${card.id}, ${CATEGORY[card.category]}, ${ruDate(card.date)}. Сработала раз: ${used}</p>
<blockquote>“${card.why}”</blockquote>
${card.active ? disable : ""}
</article>`;
}

/** Карточка сработала столько раз, на сколько решений она сослалась. */
export function cardsPage(cards: Card[], decisions: DecisionRecord[]): string {
  const list = cards.map((c) => item(c, decisions.filter((d) => d.cardIds?.includes(c.id)).length));
  return page("ru", "Карточки", cards.length ? html`${list}` : html`<p>Карточек ещё нет.</p>`);
}
