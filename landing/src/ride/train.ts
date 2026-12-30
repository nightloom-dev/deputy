/**
 * How the train moves: it only ever knows where it should stop, or that it should run. It gathers speed, runs and brakes
 * evenly, stops exactly at its mark and never passes it. Pure; the same steps whatever the frame rate.
 */
const STEP = 1 / 240;
/** Seconds over which a change of push is spread: nobody spills their tea. */
const EASE = 0.75;
/** So many seconds the carriage comes after its wheels. */
export const LAG = EASE / 2;
/** The hardest it ever brakes, metres a second each second. */
export const HARD = 9;

export interface Goal {
  /** The mark to stop at; without one the train runs on. */
  stop?: number;
  /** Metres a second, with sign when there is no mark. */
  speed: number;
  push: number;
  brake: number;
}

export class Train {
  /** Where we are, metres along the line, and how fast, as the eye sees it. */
  x: number;
  v = 0;
  a = 0;
  private raw: number;
  private rawV = 0;
  private rest = 0;
  /** The stop it is braking for, and how hard it has to. */
  private mark: number | undefined;
  private held = 0;
  private readonly past: Float64Array;
  private at = 0;
  private sum: number;

  constructor(x: number) {
    this.x = this.raw = x;
    this.past = new Float64Array(Math.round(EASE / STEP)).fill(0);
    this.sum = 0;
    this.origin = x;
  }
  /** Positions are averaged as distances from here, so nothing is lost to rounding far down the line. */
  private origin: number;

  /** Set down somewhere else, running: only in the dark of a tunnel. */
  put(x: number, v = 0): void {
    this.origin = x;
    this.raw = x;
    this.rawV = v;
    this.v = v;
    this.a = 0;
    this.rest = 0;
    this.sum = 0;
    // As if it had run at this speed all along.
    for (let i = 0; i < this.past.length; i++) {
      const back = -v * STEP * (this.past.length - 1 - i);
      this.past[i] = back;
      this.sum += back;
    }
    this.at = 0;
    this.x = x + this.sum / this.past.length;
  }

  /** Standing at its mark with nothing left to do. */
  standing(goal: Goal): boolean {
    return goal.stop !== undefined && Math.abs(goal.stop - this.x) < 0.004 && Math.abs(this.v) < 0.01;
  }

  move(seconds: number, goal: Goal): void {
    this.rest += Math.min(seconds, 0.1);
    while (this.rest >= STEP) {
      this.rest -= STEP;
      this.step(goal);
    }
  }

  private step(goal: Goal): void {
    let want = goal.speed;
    let { brake } = goal;
    if (goal.stop !== undefined) {
      const way = goal.stop - this.raw;
      const left = Math.abs(way);
      // Somebody took their hurry back while it was braking: it still has to stop at the mark, not behind it.
      if (goal.stop !== this.mark) { this.mark = goal.stop; this.held = 0; }
      const need = way * this.rawV > 0 && left > 0.5 ? (this.rawV * this.rawV) / (2 * left) : 0;
      if (need > Math.max(brake, this.held) * 1.03) this.held = Math.min(HARD, need);
      brake = Math.max(brake, this.held);
      // One step of braking ahead, so the last one lands on the mark.
      want = Math.sign(way) * Math.min(Math.abs(goal.speed), Math.max(0, Math.sqrt(2 * brake * left + (brake * STEP * 0.5) ** 2) - brake * STEP * 0.5));
      if (left < 1e-4 && Math.abs(this.rawV) < 0.05) { this.raw = goal.stop; this.rawV = 0; want = 0; }
    }
    const slower = Math.abs(want) < Math.abs(this.rawV) || want * this.rawV < 0;
    const most = (slower ? brake * 1.0001 : goal.push) * STEP;
    this.rawV += Math.max(-most, Math.min(most, want - this.rawV));
    let next = this.raw + this.rawV * STEP;
    if (goal.stop !== undefined && (goal.stop - this.raw) * (goal.stop - next) < 0 && Math.abs(this.rawV) < 0.2) { next = goal.stop; this.rawV = 0; }
    this.raw = next;
    // The body on its springs: the mean of the last moments.
    const n = this.past.length;
    const now = this.raw - this.origin;
    this.sum += now - this.past[this.at]!;
    this.past[this.at] = now;
    this.at = (this.at + 1) % n;
    if (this.at === 0) { this.sum = 0; for (const p of this.past) this.sum += p; }
    const x = this.origin + this.sum / n;
    const v = (x - this.x) / STEP;
    this.a += ((v - this.v) / STEP - this.a) * 0.12;
    this.v = v;
    this.x = x;
  }
}
