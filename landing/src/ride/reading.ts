/**
 * What scrolling means: which part of the night is being read, how far, which line is said, and what time it is out there.
 * No page and no drawing here, so it can be tested step by step.
 */

/** The scroll offsets a part of the night takes up, and the shares of it at which its lines come. */
export interface Span { from: number; to: number; marks: number[] }

export interface Place {
  part: number;
  /** How far through it, 0 to 1. */
  at: number;
  /** How many of its marks are passed. */
  step: number;
}

const clamp = (v: number, from = 0, to = 1): number => Math.min(to, Math.max(from, v));

/** Pixels one has to scroll back over a border before the part before it begins again: a trembling hand moves no train. */
const SLACK = 24;

export function placeAt(spans: Span[], scroll: number, last = -1): Place {
  let part = 0;
  while (part < spans.length - 1 && scroll >= spans[part]!.to) part++;
  if (last === part + 1 && scroll > spans[part]!.to - SLACK) part = last;
  const { from, to, marks } = spans[part]!;
  const at = clamp((scroll - from) / Math.max(1, to - from));
  return { part, at, step: marks.filter((mark) => at >= mark).length };
}

/** How long a line at a stop stays before the next one may come, seconds. */
const LINE = 1.5;

/** A stop tells its story in order: somebody who scrolled ahead still gets one line after the other. What they have seen once does not make them wait again. */
export class Story {
  /** The line that is said now; 0 is silence. */
  line = 0;
  private told = 0;
  private since = LINE;

  /** `there`: whether the train is close enough. Returns how far the things at the stop should be. */
  tell(step: number, there: boolean, seconds: number): number {
    this.since += seconds;
    if (!there) {
      this.line = 0;
      this.since = LINE;
      return Math.min(step, this.told);
    }
    let next = this.line;
    if (step < next || step <= this.told) next = step;
    else if (this.since >= LINE) next = Math.max(next, this.told) + 1;
    if (next !== this.line) { this.line = next; this.since = 0; }
    this.told = Math.max(this.told, next);
    return next;
  }
}

/** When it is what time: a stop has its minute, on a stretch time goes on from one minute to another. */
export interface Hour { from: number; to: number }

/** Minutes that pass in a second of open country. */
const PACE = 1.2;
/** In a tunnel nobody knows how far it is: seconds in which most of the way is done, at this many metres a second. */
const DARK = 1.6;
const BRISK = 8;
/** The same where the train is there and the hands are not yet. */
const LATE = 0.3;
/** Minutes the hands pass in a second at most, however soon they have to be somewhere. */
const MOST = 600;

/** The clock of the train. It is on time wherever the train stops, and only ever moves with the train. */
export class Clock {
  minute: number;
  constructor(minute: number) { this.minute = minute; }

  /** `speed` with its sign, `left`: metres to go until that hour begins, where they are known. */
  step(seconds: number, hour: Hour, speed: number, left?: number): void {
    const { minute } = this;
    const goal = clamp(minute, hour.from, hour.to);
    const gone = Math.abs(speed) * seconds;
    let next: number;
    if (left === undefined) next = minute + (goal - minute) * (1 - Math.exp((-seconds / DARK) * Math.min(1, Math.abs(speed) / BRISK)));
    else if (left > 0.3) next = minute + (goal - minute) * (gone / (gone + left));
    else if (goal === minute) next = clamp(minute + Math.sign(speed) * PACE * seconds, hour.from, hour.to);
    else next = Math.abs(goal - minute) < 0.5 ? goal : minute + (goal - minute) * (1 - Math.exp(-seconds / LATE));
    this.minute = minute + clamp(next - minute, -MOST * seconds, MOST * seconds);
  }
}
