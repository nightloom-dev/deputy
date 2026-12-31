// Translations for the public page (ADR-0021): original to English. The key is the string as the page shows it.
import { readFileSync } from "node:fs";
import { z } from "zod";
import { ACTION_OPTION, type Card, type Decision } from "../../contract.ts";
import { redact } from "../../redact.ts";
import type { DecisionRecord } from "../db.ts";

export type Translations = Record<string, string>;

const TranslationsSchema = z.record(z.string(), z.string());

/** No file: empty. Unreadable or off schema: empty and a log line, a translation never takes the process down. */
export function loadTranslations(path: string): Translations {
  try {
    return TranslationsSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(`${path}: translations skipped`, error);
    return {};
  }
}

const questions = (input: unknown): string[] => {
  const list = (input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(list)) return [];
  return list.flatMap((q) => {
    const text = (q as { question?: unknown } | null)?.question;
    return typeof text === "string" ? [redact(text)] : [];
  });
};

/** The reason and the owner's words from the cited cards, for a denial also the options refused back then: shared by a night's decision and a /try answer. */
export const verdictStrings = (d: { verdict: Decision["verdict"] | null; cardIds: string[] | null }, cards: Card[]) => ({
  reason: d.verdict ? redact(d.verdict.reason) : undefined,
  quotes: cards.filter((c) => d.cardIds?.includes(c.id)).map((card) => ({
    card, why: redact(card.why), refused: d.verdict?.kind === "deny" ? card.rejected.filter((o) => o !== ACTION_OPTION).map(redact) : [],
  })),
});

/** The untrusted strings of one decision as the public page shows them: already redacted. */
export const shownStrings = (d: DecisionRecord, cards: Card[]) => ({
  summary: redact(d.summary ?? d.tool),
  questions: questions(d.input),
  ...verdictStrings(d, cards),
});

/** A letter of another script: the owner's words are not in English. */
const FOREIGN = /[^\P{L}\p{Script=Latin}]/u;

/** The translation, if the string needs one and has one; an empty string in the file means none. */
export const translationOf = (translations: Translations, text: string): string | undefined =>
  FOREIGN.test(text) ? translations[text] || undefined : undefined;

/** Every string to translate from a night and the latest /try answers (ADR-0029), without repeats. */
export function translatable(decisions: DecisionRecord[], cards: Card[], tries: Decision[] = []): string[] {
  const all = [
    ...decisions.flatMap((d) => {
      const { summary, questions } = shownStrings(d, cards);
      return [summary, ...questions];
    }),
    ...[...decisions, ...tries].flatMap((d) => {
      const { reason, quotes } = verdictStrings(d, cards);
      return [reason ?? "", ...quotes.flatMap((q) => [q.why, ...q.refused])];
    }),
  ];
  return [...new Set(all.filter((text) => FOREIGN.test(text)))];
}
