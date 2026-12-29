// The verdict as a word for every page; the card's phrase and its translation for the public ones. why is already redacted (INV-19).
import type { Card, Verdict } from "../../contract.ts";
import { redact } from "../../redact.ts";
import { slip } from "./board.ts";
import { html, type Html } from "./html.ts";
import { translationOf, type Translations } from "./translations.ts";

export const VERDICT: Record<Verdict["kind"], string> = { allow: "allowed", deny: "denied", hold: "held", answer: "answered" };

/** The translation on its own line under the original (ADR-0021), redacted too. text: exactly as on the page. */
export const english = (translations: Translations, text: string): Html | string => {
  const translated = translationOf(translations, text);
  return translated ? html`<p lang="en">${redact(translated)}</p>` : "";
};

export const quote = ({ card, why }: { card: Card; why: string }, translations: Translations, big = false): Html =>
  html`${slip(why, { from: `${redact(card.id)}, ${redact(card.date.slice(0, 10))}`, big })}
${english(translations, why)}`;

export const reasonLine = (reason: string, translations: Translations): Html =>
  html`<p>Deputy: ${reason}</p>
${english(translations, reason)}`;
