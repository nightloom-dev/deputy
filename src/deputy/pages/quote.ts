// The verdict as a word for every page; the card's phrase in English for the public ones. why is already redacted (INV-19).
import type { Card, Verdict } from "../../contract.ts";
import { redact } from "../../redact.ts";
import { slip } from "./board.ts";
import { html, type Html } from "./html.ts";
import { translationOf, type Translations } from "./translations.ts";

export const VERDICT: Record<Verdict["kind"], string> = { allow: "allowed", deny: "denied", hold: "held", answer: "answered" };

/** The translation instead of the original (ADR-0036), redacted too; no translation: the text, or `original` on the owner's pages. */
export const english = (translations: Translations, text: string, original = text): string => {
  const translated = translationOf(translations, text);
  return translated ? redact(translated) : original;
};

/** What the owner turned down back then: without it a denial of exactly that option looks like a mistake. */
export const refusedThen = (options: string[], translations: Translations): Html | string =>
  options.length ? html`<p>Refused then: ${options.map((text) => `“${english(translations, text)}”`).join(", ")}</p>` : "";

type Quote = { card: Card; why: string; refused: string[] };

export const quote = ({ card, why, refused }: Quote, translations: Translations, big = false): Html =>
  html`${slip(english(translations, why), { from: `${redact(card.id)}, ${redact(card.date.slice(0, 10))}`, big })}
${refusedThen(refused, translations)}`;

export const reasonLine = (reason: string, translations: Translations): Html =>
  html`<p>Deputy: ${english(translations, reason)}</p>`;
