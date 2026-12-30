import { passed, settled, waiting } from '../data/night.ts';
import type { Decision, Night } from '../data/types.ts';
import { type Safe, html } from './html.ts';
import { rowPlate, slip } from './parts.ts';

/** What a settled row rests on: the owner's words, or the deputy's remark. */
export function basis(d: Decision): Safe {
  if (d.settled?.how === 'overruled') return slip(d.settled.card);
  if (d.card) return slip(d.card);
  return html`<span class="row__note">${d.note}</span>`;
}

/** The night as a printed timetable. Yellow paper waits for the owner, white paper is settled. */
export function timetable(night: Night): Safe {
  const first = waiting(night);
  return html`
    ${first.length > 0 && html`<section class="sheet sheet--wait" aria-labelledby="check-first">
      <h3 class="sheet__title" id="check-first">Check first</h3>
      <ol class="rows">${first.map((d) => html`<li class="row">
        <time class="row__time">${d.at}</time>
        <p class="row__title">${d.title}</p>
        ${rowPlate(d)}
        <p class="row__basis">${d.note}</p>
      </li>`)}</ol>
    </section>`}
    <section class="sheet" aria-labelledby="settled">
      <h3 class="sheet__title" id="settled">Settled from your cards</h3>
      <ol class="rows">${settled(night).map((d) => html`<li class="row">
        <time class="row__time">${d.at}</time>
        <p class="row__title">${d.title}</p>
        ${rowPlate(d)}
        <p class="row__basis">${basis(d)}</p>
      </li>`)}</ol>
      <p class="sheet__rest"><b class="figures">${passed(night)}</b> small jobs passed without stopping.</p>
    </section>`;
}
