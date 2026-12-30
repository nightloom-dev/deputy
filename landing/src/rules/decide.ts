/**
 * The deputy's rulings. A model is only asked one thing: is there a similar case on file?
 * Everything after that is this function, so the same case always gets the same answer.
 *
 *   1. What can't be undone waits for the owner. No card changes that.
 *   2. A search that failed is not a yes. It waits too.
 *   3. A denial needs a real card to quote.
 *   4. A question gets the owner's own earlier answer, or it waits.
 *   5. With nothing on file the work goes on, and the owner checks it in the morning.
 */

export type ActionKind =
  | 'routine'
  | 'dependency' | 'service' | 'schema' | 'api' | 'delete'
  | 'question'
  | 'push' | 'deploy' | 'publish';

export interface Card {
  id: number;
  topic: string;
  /** `yes` and `no` settle actions. `answer` settles questions. */
  choice: 'yes' | 'no' | 'answer';
  /** The owner, word for word. */
  words: string;
  /** ISO date of when they said it. */
  date: string;
}

/** What the search came back with. It names a card, it doesn't get to describe one. */
export type Search = { ok: true; card: number | null } | { ok: false };

export type Ruling =
  | { verdict: 'allowed'; card: Card | null; check: boolean }
  | { verdict: 'denied'; card: Card; check: false }
  | { verdict: 'answered'; card: Card; check: false }
  | { verdict: 'held'; card: null; check: true; because: 'final' | 'search-failed' | 'no-answer' };

const FINAL: ReadonlySet<ActionKind> = new Set(['push', 'deploy', 'publish']);

export function decide(kind: ActionKind, search: Search, file: readonly Card[]): Ruling {
  if (kind === 'routine') return { verdict: 'allowed', card: null, check: false };
  if (FINAL.has(kind)) return held('final');
  if (!search.ok) return held('search-failed');

  // The card is read from the file, never from the search. An invented number finds nothing.
  const card = file.find((c) => c.id === search.card && c.words.trim() !== '') ?? null;

  if (kind === 'question') return card ? { verdict: 'answered', card, check: false } : held('no-answer');
  if (card?.choice === 'no') return { verdict: 'denied', card, check: false };
  if (card?.choice === 'yes') return { verdict: 'allowed', card, check: false };
  return { verdict: 'allowed', card: null, check: true };
}

function held(because: 'final' | 'search-failed' | 'no-answer'): Ruling {
  return { verdict: 'held', card: null, check: true, because };
}
