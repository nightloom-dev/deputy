// Cards on admin (SPEC §10, §14): what Deputy remembers, how often each card was used, "Turn off".
import type { Card, Category } from "../../contract.ts";
import type { DecisionRecord, Run } from "../db.ts";
import { adminPage, day, head, plate, slip } from "./board.ts";
import { html, type Html } from "./html.ts";

const CATEGORY: Record<Category, string> = {
  dependency: "dependency", service: "service", schema: "data schema", public_api: "public API",
  delete: "deletion", irreversible: "irreversible", question: "question", other: "other",
};

// chosen null: all we know is that the owner said no.
const KINDS: Record<string, { label: string; has: (card: Card) => boolean }> = {
  all: { label: "All", has: () => true },
  no: { label: "You said no", has: (c) => c.active && c.chosen === null },
  yes: { label: "You chose", has: (c) => c.active && c.chosen !== null },
  off: { label: "Turned off", has: (c) => !c.active },
};

const kind = (card: Card): Html => {
  if (!card.active) return plate("turned off", "through");
  return card.chosen === null ? plate("you said no", "no") : plate("you chose", "through");
};

const item = (card: Card, used: number): Html => html`<article class="row card">
<div class="when">${day(card.date)}</div>
<div class="title">${slip(card.why, { uses: used })}</div>
<div class="how">${kind(card)}</div>
<div class="aside"><div><h2><span class="away">[${card.active ? "on" : "turned off"}] </span>${card.question}</h2>
<p>${card.id}, ${CATEGORY[card.category]}, <time>${card.date.slice(0, 10)}</time>. Times used: ${used}</p></div>
${card.active ? html`<form method="post" action="/cards/${card.id}/disable">
<button class="plain">Turn off</button></form>` : ""}</div>
</article>`;

export type CardQuery = { q?: string; show?: string };

/** A card was used as many times as there are decisions that cite it. */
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
    : html`<p class="empty">No cards match. <a href="/cards">Show all cards</a></p>`;
  return adminPage("Cards", html`${head({
    title: "Your cards",
    lead: "Everything you have already decided, in your own words. Without a card like this Deputy denies nothing.",
  })}
${cards.length ? html`<section class="sheet"><div class="top">
<form class="search" action="/cards" role="search"><input type="search" name="q" value="${q.trim()}" aria-label="Search your cards" placeholder="Search your cards">
<input type="hidden" name="show" value="${current}"><button class="quiet">Search</button></form>
<div class="options" role="group" aria-label="Which cards">${filters}</div></div>
<div class="rows">${list}</div></section>` : html`<p class="empty">No cards yet.</p>`}`, { current: "/cards", running });
}
