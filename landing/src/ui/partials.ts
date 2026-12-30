/** Pieces of pages that are the same everywhere or come from data. The build writes them into the HTML. */
import { readFileSync } from 'node:fs';
import { NIGHTS } from '../data/sample.ts';
import { pictures } from '../ride/compartment.ts';
import { RULES, WIDE, firstSheets } from '../ride/sets.ts';
import { Safe, html } from './html.ts';
import { ticket } from './parts.ts';
import { timetable } from './timetable.ts';

const CODE = 'https://github.com/nightloom-dev/deputy';
const LINKS: [href: string, text: string][] = [['#try', 'Try it'], ['#nights', 'Open nights'], [CODE, 'Code']];

/** Floats on the window; the clock and the pause belong to the ride. */
const header = (): Safe => html`<header class="bar bar--over bar--ride bar--landing">
  <a class="bar__name" href="/">Deputy</a>
  <div class="bar__hour">
    <span class="bar__clock" data-clock aria-hidden="true">23:40</span>
    <button class="bar__pause" type="button" data-pause aria-label="Pause motion" title="Pause motion"></button>
  </div>
  <nav class="bar__nav" aria-label="Site">${LINKS.map(([href, text]) => html`
    <a href="${href}" class="bar__wide">${text}</a>`)}
    <a href="#morning" data-skip>Skip to morning</a>
  </nav>
</header>`;

const footer = (): Safe => html`<footer class="foot wrap">
  <p class="foot__what"><b>Deputy</b> was built for Hack-mas. Claude Code runs on one Fly.io Sprite, the deputy on another.</p>
  <nav class="foot__links" aria-label="Pages">${LINKS.map(([href, text]) => html`
    <a href="${href}">${text}</a>`)}
  </nav>
</footer>`;

const painted = <T>(name: string): T => JSON.parse(readFileSync(new URL(`../../../src/deputy/pages/landing/ride/${name}.json`, import.meta.url), 'utf8')) as T;

/**
 * What the first picture of a page is made of, asked for before the scripts are here that will want it: the places it shows, and the compartment around the window (`cabin`),
 * where the table may be empty (`bare`).
 * Only where the page begins at its beginning: who comes back to the middle of it sees another place first.
 */
function early(argument: string): Safe {
  const names = argument.split(' ');
  const kits = names.filter((name) => name !== 'cabin' && name !== 'bare');
  const sheets = kits.map((kit) => ({ kit, all: painted<{ sheets: Record<string, [w: number, h: number]> }>(`${kit}/place`).sheets }));
  // The largest takes longest to unpack, so it goes first.
  const country = RULES.map(([set, rule]) => [rule, sheets.flatMap(({ kit, all }) => firstSheets(Object.keys(all), set).map((name) => ({ file: `${kit}/${name}.webp`, size: all[name]![0] * all[name]![1] }))).sort((a, b) => b.size - a.size).map(({ file }) => file)]);
  const { parts } = painted<{ parts: Parameters<typeof pictures>[0] }>('cabin/relief');
  const inside = (shape: 'tall' | 'wide'): string[] => pictures(parts, shape, names.includes('bare')).map(([, file]) => `cabin/${file}`);
  const cabin = names.includes('cabin') ? [[WIDE, inside('wide')], ['all', inside('tall')]] : [['all', ['cabin/frost.webp']]];
  const maps = [...kits.map((kit) => `${kit}/place.json`), ...(names.includes('cabin') ? ['cabin/relief.json'] : [])];
  return new Safe(`<link rel="preload" href="/node_modules/@jsquash/webp/codec/dec/webp_dec.wasm" as="fetch" crossorigin>
<script>
if (!location.hash && performance.getEntriesByType('navigation')[0]?.type === 'navigate') {
  const here = (lists) => lists.find(([rule]) => matchMedia(rule).matches)[1];
  for (const file of [...${JSON.stringify(maps)}, ...here(${JSON.stringify(country)}), ...here(${JSON.stringify(cabin)})])
    document.head.append(Object.assign(document.createElement('link'), { rel: 'preload', as: 'fetch', crossOrigin: '', href: '/landing/ride/' + file }));
}
</script>`);
}

export const PARTIALS: Record<string, (argument: string) => Safe> = {
  header,
  footer,
  early,
  timetable: () => timetable(NIGHTS[0]!),
  'ruling-ticket': () => ticket({
    id: 16, topic: 'Queues and caches', choice: 'yes', date: '2026-12-29',
    words: 'ok, redis is fine for this one. the bakery next door is joining',
  }, { when: 'this morning' }),
};

/** `<!-- @name argument -->` → the piece. `<!-- @live:name -->` stays: the server puts live data there (src/deputy/pages/public.ts). */
export function fill(page: string): string {
  return page.replace(/<!-- @([\w-]+)(?: ([^>]*?))? -->/g, (_, name: string, argument = '') => {
    const partial = PARTIALS[name];
    if (!partial) throw new Error(`No partial called ${name}`);
    return String(partial(argument.trim()));
  });
}
