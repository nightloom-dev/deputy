// Общее для публичной страницы и /try: вердикт словом, фраза карточки и перевод. why — уже после redact (INV-19).
import type { Card, Verdict } from "../../contract.ts";
import { redact } from "../../redact.ts";
import { html, type Html } from "./html.ts";
import { translationOf, type Translations } from "./translations.ts";

export const VERDICT: Record<Verdict["kind"], string> = {
  allow: "allowed", deny: "denied", hold: "held for the owner", answer: "answered",
};
export const quote = (card: Card, why: string): Html =>
  html`<blockquote>${redact(card.id)}, ${redact(card.date.slice(0, 10))}: “${why}”</blockquote>`;

/** Перевод отдельной строкой под оригиналом (ADR-0021), тоже через redact. text — ровно как на странице. */
export const english = (translations: Translations, text: string): Html | string => {
  const translated = translationOf(translations, text);
  return translated ? html`<p lang="en">${redact(translated)}</p>` : "";
};
