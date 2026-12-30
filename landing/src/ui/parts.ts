import type { Card, Decision, Verdict } from '../data/types.ts';
import { day, shortDay } from './format.ts';
import { type Safe, html } from './html.ts';

/** Each ruling in a word or two. */
export const VERDICTS: Record<Verdict, string> = {
  allowed: 'Allowed',
  denied: 'Denied',
  answered: 'Answered',
  held: 'Held',
  slipped: 'Got past me',
};

/** The enamel plate under a name board: one word, the ruling. */
export function plate(verdict: Verdict, size: 'board' | 'row' = 'board', text = VERDICTS[verdict]): Safe {
  const look = { allowed: 'yes', answered: 'yes', denied: 'no', held: 'held', slipped: 'slipped' }[verdict];
  return html`<p class="plate plate--${look} ${size === 'row' && 'plate--row'}">${text}</p>`;
}

/** In a row, a plate shows where the decision stands now, including what the owner did about it. */
export function rowPlate(d: Decision): Safe {
  if (d.settled?.how === 'overruled') return html`<p class="plate plate--row plate--mine">Overruled</p>`;
  if (d.settled?.how === 'sent') return html`<p class="plate plate--row plate--yes">Sent</p>`;
  if (d.settled?.how === 'dropped') return html`<p class="plate plate--row plate--no">Dropped</p>`;
  if (d.settled && d.verdict === 'slipped') return html`<p class="plate plate--row plate--yes">Kept</p>`;
  return plate(d.verdict, 'row');
}

/** The owner's words with anything secret cut out of them. */
export function words(text: string): Safe {
  return html`${text.split('[cut]').map((part, i) => (i ? html`<span class="cut"><span class="away">(a key was here)</span></span>${part}` : html`${part}`))}`;
}

export function ticket(card: Card, options: { clipped?: boolean; when?: string; tag?: 'figure' | 'div' } = {}): Safe {
  return html`<figure class="ticket" ${options.clipped && html`data-clipped`}>
    <blockquote class="ticket__words">${words(card.words)}</blockquote>
    <figcaption class="ticket__foot"><span>You, ${options.when ?? day(card.date)}</span><span>Card ${card.id}</span></figcaption>
  </figure>`;
}

/** A ticket small enough for a row. */
export function slip(card: Card): Safe {
  return html`<span class="slip"><q>${words(card.words)}</q> <span class="slip__when">${shortDay(card.date)}</span></span>`;
}

export function board(at: string | null, name: string, sub: string, tag: 'h2' | 'p' = 'p'): Safe {
  return html`<div class="sign__board">
    ${at && html`<time class="sign__time">${at}</time>`}
    ${tag === 'h2' ? html`<h2 class="sign__name" style="--letters: ${name.length}">${name}</h2>` : html`<p class="sign__name" style="--letters: ${name.length}">${name}</p>`}
    <p class="sign__sub">${sub}</p>
  </div>`;
}
