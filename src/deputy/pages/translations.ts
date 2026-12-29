// Переводы для публичной страницы (ADR-0021): «оригинал → английский». Ключ — строка, как она видна на странице.
import { readFileSync } from "node:fs";
import { z } from "zod";
import type { Card, Decision } from "../../contract.ts";
import { redact } from "../../redact.ts";
import type { DecisionRecord } from "../db.ts";

export type Translations = Record<string, string>;

const TranslationsSchema = z.record(z.string(), z.string());

/** Нет файла — пусто; не читается или не по схеме — то же и запись в лог: из-за перевода процесс не падает. */
export function loadTranslations(path: string): Translations {
  try {
    return TranslationsSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(`${path}: переводы пропущены`, error);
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

/** Причина и слова владельца из процитированных карточек: общее у решения ночи и ответа /try. */
export const verdictStrings = (d: { verdict: Decision["verdict"] | null; cardIds: string[] | null }, cards: Card[]) => ({
  reason: d.verdict ? redact(d.verdict.reason) : undefined,
  quotes: cards.filter((c) => d.cardIds?.includes(c.id)).map((card) => ({ card, why: redact(card.why) })),
});

/** Чужие строки одного решения так, как их показывает публичная страница: уже после redact. */
export const shownStrings = (d: DecisionRecord, cards: Card[]) => ({
  summary: redact(d.summary ?? d.tool),
  questions: questions(d.input),
  ...verdictStrings(d, cards),
});

const CYRILLIC = /\p{Script=Cyrillic}/u;

/** Перевод строки, если он нужен и есть; пустая строка в файле — перевода нет. */
export const translationOf = (translations: Translations, text: string): string | undefined =>
  CYRILLIC.test(text) ? translations[text] || undefined : undefined;

/** Все переводимые строки ночи и последних ответов /try (ADR-0029), без повторов. */
export function translatable(decisions: DecisionRecord[], cards: Card[], tries: Decision[] = []): string[] {
  const all = [
    ...decisions.flatMap((d) => {
      const { summary, questions } = shownStrings(d, cards);
      return [summary, ...questions];
    }),
    ...[...decisions, ...tries].flatMap((d) => {
      const { reason, quotes } = verdictStrings(d, cards);
      return [reason ?? "", ...quotes.map((q) => q.why)];
    }),
  ];
  return [...new Set(all.filter((text) => CYRILLIC.test(text)))];
}
