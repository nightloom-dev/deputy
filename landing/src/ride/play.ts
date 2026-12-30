/** What happens at the stops once the train stands: driven by how far the reader is. */
import type { HaltState } from './places/halt.ts';
import type { SidingState } from './places/siding.ts';
import type { Verdict } from '../data/types.ts';
import { Cue, arm, clamp, drop, smooth } from './cue.ts';
import type { Doing } from './figure.ts';

/** The step of a part of the night that the reader has left behind. */
export const PAST = 99;

/** 23:40: he has your ticket. When you go on he puts it into his bag and lifts the lantern, and the train leaves. */
export class StationPlay {
  readonly state: Doing = { hands: 0, eyes: 1 };
  /** Seconds the lantern takes to go up. */
  private static readonly RAISE = 0.8;
  private readonly raise = new Cue(0, StationPlay.RAISE * 1.6);
  private time = 0;

  /** The lantern stays up until the train stands here again. */
  tell(step: number, here: boolean): void { if (step >= PAST) this.raise.tell(true); else if (here) this.raise.tell(false); }

  step(seconds: number, calm: boolean): void {
    this.raise.step(seconds, calm);
    this.time += calm ? 0 : seconds;
    this.state.hands = smooth(this.raise.age / StationPlay.RAISE);
    // Every now and then he looks at the ticket.
    const now = this.time % 11;
    this.state.eyes = calm || this.raise.age > 0 || now < 4.6 || now > 7.2 ? 1 : 0;
  }
}

/** Seconds he takes for holding your card up to the window: up, long enough to be read, and down again. */
export const SHOWN = 4.6;
class Showing {
  /** How far it is up. */
  at = 0;
  private cue = new Cue(0.55, SHOWN);
  private on = false;

  /** Every time from the beginning, even if he was called away only a moment ago. */
  tell(on: boolean): void { if (on && !this.on) this.cue = new Cue(0.55, SHOWN); this.cue.tell(this.on = on); }

  step(seconds: number, calm: boolean): void {
    this.cue.step(seconds, calm);
    const { age } = this.cue;
    const up = this.on && !calm ? Math.min(smooth(age / 1.1), smooth((SHOWN - age) / 1.3)) : 0;
    // Called away in the middle of it he still has to take his arm down.
    this.at = calm ? up : this.at + Math.max(-1.7 * seconds, Math.min(1.7 * seconds, up - this.at));
  }
}

/** 02:14: he reads the card, the punch goes through it, he holds it up to the window, the plate drops, the signal clears. */
export class HaltPlay {
  readonly state: HaltState = { plate: 0, arm: 0, waits: 0, shaken: [-1, -1], hands: 0, eyes: 1 };
  punch = 0;
  private readonly reads = new Cue(0.7, 0.1);
  private readonly knows = new Cue(0.5, 0.1);
  private readonly punched = new Cue(0.1, 0.34);
  private readonly plate = new Cue(0.95, 0.85);
  private readonly arm = new Cue(0.1, 2.0);
  private readonly shows = new Showing();
  private done = 0;

  /** What has happened stays so when the train leaves; what has not waits for the train. Once the reader has gone on, it has all happened. */
  tell(step: number, here: boolean): void {
    if (step < 0) this.done = 0; else if (here || step < this.done || step >= PAST) this.done = Math.min(3, step);
    this.reads.tell(here);
    this.knows.tell(this.done >= 2);
    this.punched.tell(this.done >= 2);
    this.plate.tell(this.done >= 2);
    this.arm.tell(this.done >= 3);
    this.shows.tell(here && this.done >= 2 && step < PAST);
  }

  step(seconds: number, calm: boolean): void {
    for (const c of [this.reads, this.knows, this.punched, this.plate, this.arm, this.shows]) c.step(seconds, calm);
    this.state.hands = this.shows.at;
    this.punch = clamp(drop(this.punched.age / 0.34));
    this.state.plate = drop(this.plate.age / 0.85);
    this.state.arm = arm(this.arm.age / 1.5);
    // While he waits he looks up at us now and then.
    this.state.eyes = this.reads.age > 0 && this.knows.age <= 0 && this.reads.age % 9 < 5.8 ? 0 : 1;
    // The plate falls for half a second; the arm meets its stop after 0.8.
    this.state.shaken = [this.plate.since(0.49), this.arm.since(0.8)];
  }
}

/** Lifts the dark lantern over the barrier, hangs it on our side, lets go and takes his hand back: how far that has come, by the seconds since he began. */
export const HANG = 2.5;
export function hang(age: number): number {
  if (age < 1.3) return 0.62 * smooth(age / 1.3);
  if (age < 1.55) return 0.62 + 0.04 * ((age - 1.3) / 0.25);
  return 0.66 + 0.34 * smooth((age - 1.55) / (HANG - 1.55));
}
/** He looks at the hook while his hand is there. */
const watched = (age: number): 0 | 1 => (age > 0 && age < 1.75 ? 0 : 1);

/** A match, then the wick takes: a flicker at first, then a flame that breathes. */
function burning(since: number, time: number, calm: boolean): number {
  const a = clamp(since);
  const catching = a < 1 ? a * (0.72 + 0.28 * Math.sin(a * 34) * (1 - a)) : 1;
  return catching * (calm ? 1 : 0.94 + 0.07 * Math.sin(time * 6.1) * Math.sin(time * 2.7 + 1) + 0.03 * Math.sin(time * 15.3));
}

/** 03:50: he hangs the lantern on the barrier, it catches, and the plate says why nobody moves. It burns on when we leave. */
export class SidingPlay {
  readonly state: SidingState = { plate: 0, lit: 0, shaken: [-1], hands: 0, eyes: 1 };
  private readonly hang = new Cue(0.35, HANG);
  private readonly lamp = new Cue(1.85, 0.9);
  private readonly plate = new Cue(2.6, 0.85);
  private done = 0;
  private time = 0;

  tell(step: number, here: boolean): void {
    if (step < 0) this.done = 0; else if (here || step < this.done || step >= PAST) this.done = Math.min(2, step);
    for (const c of [this.hang, this.lamp, this.plate]) c.tell(this.done >= 1);
  }

  step(seconds: number, calm: boolean): void {
    for (const c of [this.hang, this.lamp, this.plate]) c.step(seconds, calm);
    this.time += calm ? 0 : seconds;
    this.state.hands = hang(this.hang.age);
    this.state.eyes = watched(this.hang.age);
    this.state.lit = burning(this.lamp.age / 0.9, this.time, calm);
    this.state.plate = drop(this.plate.age / 0.85);
    this.state.shaken = [this.plate.since(0.49)];
  }
}

/** What the plate says about each ruling. */
export const RULED: Record<Verdict, string[]> = {
  allowed: ['Allowed'],
  denied: ['Denied'],
  answered: ['Answered'],
  held: ['Held till', 'morning'],
  slipped: ['Got past me'],
};

/** Seconds a plate stays behind the board before it comes down: the punch goes first. */
const BEHIND = 0.55;

/** Any stop: a ruling comes down under the board, the punch goes through the card that decided it, and the signal clears unless the matter waits. Another ruling takes the place of the last one. */
export class RulingPlay {
  readonly state: HaltState & { lit: number } = { plate: 0, arm: 0, waits: 0, lit: 0, shaken: [-1, -1], hands: 0, eyes: 1 };
  /** How far the punch is through the card. */
  punch = 0;
  private readonly punched = new Cue(0.1, 0.34);
  private readonly plate = new Cue(BEHIND, 0.85);
  private readonly arm = new Cue(1.5, 2.0);
  private readonly lamp = new Cue(0.2, 0.9);
  private readonly hang = new Cue(0.1, HANG);
  private readonly came = new Cue(0.7, 0.1);
  private readonly shows = new Showing();
  private readonly say: (verdict: Verdict) => void;
  /** Whether the punch goes through the card on the table. */
  private readonly card: boolean;
  /** Whether the lantern hangs on a barrier when the matter waits: elsewhere he holds it. */
  private readonly barrier: boolean;
  private want: Verdict | null = null;
  private said: Verdict | null = null;
  private told = false;
  private here = false;
  private time = 0;

  /** `say`: writes that ruling on the plate, while nobody sees it. */
  constructor(say: (verdict: Verdict) => void, card = true, barrier = false) { this.say = say; this.card = card; this.barrier = barrier; }

  rule(verdict: Verdict): void { this.want = verdict; }

  /** The ruling is given once the train stands there, and stays when it leaves. */
  tell(step: number, here: boolean): void { this.came.tell(this.here = here); if (step < 1) this.told = false; else if (here) this.told = true; }

  step(seconds: number, calm: boolean): void {
    const { plate, want, hang: hung, came } = this;
    // The old plate goes up behind the board before the new one comes down.
    if (this.said !== want && (calm || plate.age <= -BEHIND)) { this.said = want; if (want) this.say(want); }
    const now = this.told && this.said !== null && this.said === want;
    this.punched.tell(now && this.card);
    plate.tell(now);
    this.arm.tell(now && want !== 'held');
    hung.tell(now && want === 'held' && this.barrier);
    came.step(seconds, calm);
    hung.step(seconds, calm);
    this.lamp.tell(now && want === 'held' && (!this.barrier || hung.age > 1.5));
    // A no and an answer are your own words.
    this.shows.tell(now && this.here && !this.barrier && (want === 'denied' || want === 'answered'));
    for (const c of [this.punched, plate, this.arm, this.lamp, this.shows]) c.step(seconds, calm);
    this.time += calm ? 0 : seconds;
    this.punch = clamp(drop(this.punched.age / 0.34));
    const s = this.state;
    s.hands = this.barrier ? hang(hung.age) : this.shows.at;
    // He reads what is asked, looks up for an answer, and looks at the card once more while the punch goes through.
    s.eyes = hung.age > 0 ? watched(hung.age) : calm || !(now ? plate.age < 0.25 : came.age > 0 && came.age < 2.8) ? 1 : 0;
    s.plate = drop(plate.age / 0.85);
    s.arm = arm(this.arm.age / 1.5);
    s.waits = s.lit = burning(this.lamp.age / 0.9, this.time, calm);
    s.shaken = [plate.since(0.49), this.arm.since(0.8)];
  }
}

/** 05:40: he walks along the path beside the line, and the train keeps to his pace as long as somebody reads. */
export class WalkPlay {
  /** Where he is, metres along the line; not a number while he is nowhere near. */
  x = NaN;
  /** Metres a second: his steps are drawn for this pace. */
  static readonly PACE = 1.2245;
  /** Metres of one double step, and the moment of it that looks best when nothing may move. */
  private static readonly STRIDE = 1.2;
  private static readonly POSE = 0.94;
  /** How the train comes up to him: the last metres as gently as somebody who slows down to walk along. */
  private static readonly EASE = 2.2;
  private static readonly SOFT = 2.8;

  /** The speed the train should have, metres a second. `offset`: how far ahead of our window he should be. */
  pace(at: number, offset: number): number {
    const gap = this.x - offset - at;
    if (Number.isNaN(gap)) return 8.5;
    const { EASE, SOFT, PACE } = WalkPlay;
    return PACE + Math.sign(gap) * Math.min(7.3, Math.sqrt(2 * EASE * Math.abs(gap) + SOFT * SOFT) - SOFT);
  }

  /** Metres it takes to come down from this speed to his. */
  static ahead(speed: number): number {
    const { EASE, SOFT, PACE } = WalkPlay;
    const v = Math.abs(speed);
    const slow = Math.min(v, 8.5);
    return ((Math.max(0, slow - PACE) + SOFT) ** 2 - SOFT * SOFT) / (2 * EASE) + Math.max(0, v * v - slow * slow) / 5;
  }

  /** `here`: whether the fog is all around and the reader is in it. `view`: metres the window shows to each side at his distance. */
  step(seconds: number, o: { calm: boolean; here: boolean; at: number; speed: number; offset: number; view: number }): void {
    const off = Math.abs(this.x - o.at);
    if (!o.here) { if (off > 60) this.x = NaN; }
    else if (o.calm) {
      if (!(off < o.view)) this.x = (Math.round((o.at + o.offset) / WalkPlay.STRIDE - WalkPlay.POSE) + WalkPlay.POSE) * WalkPlay.STRIDE;
    } else if (!(off < 70)) {
      // He comes into the window from ahead, wherever the train comes from.
      this.x = o.at + (o.speed < -0.1 ? -1 : 1) * Math.max(o.view + 2, WalkPlay.ahead(o.speed)) + o.offset;
    }
    if (!o.calm) this.x += seconds * WalkPlay.PACE;
  }
}
