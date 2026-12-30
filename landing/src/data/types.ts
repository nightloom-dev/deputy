import type { ActionKind, Card, Search } from '../rules/decide.ts';

export type { ActionKind, Card, Search };

export type Verdict = 'allowed' | 'denied' | 'answered' | 'held' | 'slipped';

/** One stop of the night. */
export interface Decision {
  id: string;
  /** Clock time, '02:14'. */
  at: string;
  kind: ActionKind;
  /** The line in the timetable. */
  title: string;
  /** The name on the station board, and one line under it. */
  board: string;
  sub: string;
  /** What Claude tried to do, or asked, word for word. */
  asked: string;
  /** Why Claude wanted it. */
  why: string;
  /** What happened after the ruling. */
  next: string;
  verdict: Verdict;
  card: Card | null;
  /** Needs the owner in the morning. */
  check: boolean;
  /** The deputy's own remark, for stops without a card. */
  note: string;
  /** What the owner did with it, once they have. */
  settled: Settled | null;
}

export type Settled =
  | { how: 'agreed' }
  | { how: 'sent' }
  | { how: 'dropped' }
  | { how: 'overruled'; card: Card };

export interface Night {
  id: string;
  /** ISO date of the evening. */
  evening: string;
  start: string;
  end: string;
  project: string;
  task: string;
  /** `done`, or the limit that ended it. */
  state: 'done' | 'money' | 'time' | 'turns';
  outcome: string;
  cost: number;
  budget: number;
  turns: number;
  maxTurns: number;
  /** Small actions that went by without a stop. */
  passed: { what: string; count: number }[];
  decisions: Decision[];
}

export interface FiledCard extends Card {
  /** Project whose history it was found in, or the night the owner overruled something. */
  from: string;
  used: number;
}
