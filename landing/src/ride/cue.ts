/** Something that happens once the reader has come this far, and is taken back when they go back. */
export class Cue {
  /** Seconds since it began. Below zero it has not. */
  age: number;
  private on = false;
  private readonly wait: number;
  private readonly span: number;

  /** `wait`: seconds before it begins; `span`: how long it takes. */
  constructor(wait: number, span: number) { this.wait = wait; this.span = span; this.age = -wait; }

  tell(on: boolean): void { this.on = on; }

  step(seconds: number, calm: boolean): void {
    if (calm) this.age = this.on ? 1e3 : -this.wait;
    else if (this.on) this.age += seconds;
    else this.age = Math.max(-this.wait, Math.min(this.age, this.span) - seconds * 2);
  }

  /** Seconds since a moment inside it, only on the way forward: what is taken back shakes nothing. */
  since(moment: number): number { return this.on ? this.age - moment : -1; }
}

export const clamp = (v: number): number => Math.min(1, Math.max(0, v));
export const smooth = (v: number): number => { const t = clamp(v); return t * t * (3 - 2 * t); };
/** 0 before `from`, 1 after `to`, which may lie the other way round. */
export const ramp = (from: number, to: number, v: number): number => smooth((v - from) / (to - from));

/** A thing let go: falls, hits its stop, bounces twice. */
export function drop(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  const t = v * 1.75;
  if (t < 1) return t * t;
  if (t < 1.5) { const q = (t - 1.25) / 0.25; return 1 - 0.07 * (1 - q * q); }
  const q = (t - 1.625) / 0.125;
  return 1 - 0.018 * (1 - q * q);
}

/** The wire pulls, the arm swings down past its place and comes to rest. */
export function arm(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1.6) return 1;
  const s = smooth(v * 1.9);
  return s + (v > 0.4 ? 0.10 * Math.sin((v - 0.4) * 17) * Math.exp(-(v - 0.4) * 6) : 0);
}
