// Общее для публичной страницы и /try: вердикт словом и фраза карточки. why — уже после redact (INV-19).
import type { Card, Verdict } from "../../contract.ts";
import { redact } from "../../redact.ts";
import { html, type Html } from "./html.ts";

export const VERDICT: Record<Verdict["kind"], string> = {
  allow: "allowed", deny: "denied", hold: "held for the owner", answer: "answered",
};
export const quote = (card: Card, why: string): Html =>
  html`<blockquote>${redact(card.id)}, ${redact(card.date.slice(0, 10))}: “${why}”</blockquote>`;
