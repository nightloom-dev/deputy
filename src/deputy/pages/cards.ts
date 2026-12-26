// Карточки на admin. Заглушка: полная страница с кнопками — отдельная задача.
import type { Card } from "../../contract.ts";
import { html, page } from "./html.ts";

export const cardsPage = (cards: Card[]): string =>
  page(
    "ru",
    "Карточки",
    html`<ul>${cards.map((c) => html`<li>${c.question} — ${c.why} (${c.active ? "включена" : "выключена"})</li>`)}</ul>`,
  );
