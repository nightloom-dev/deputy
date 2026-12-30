/** The ride: everything behind the window. The page says which part of the night is being read and how far; the ride does the rest. */
import type { Texture } from 'three';
import { SUNRISE } from './air.ts';
import { type Relief, loadRelief, pictures } from './compartment.ts';
import { smooth } from './cue.ts';
import { Depot } from './depot.ts';
import { Driver, type Leg } from './driver.ts';
import { LOW, type Lens, SHOT, SHOT_TALL, lensFor, lowLens } from './lens.ts';
import { Card, Kit } from './load.ts';
import { Oncoming, oncoming } from './oncoming.ts';
import { type Thing, uses } from './piece.ts';
import { PLANS, type Shape } from './plans.ts';
import { PAST } from './play.ts';
import { type Cast, Rehearsal } from './rehearsal.ts';
import { SMALL, type Step, setHere } from './sets.ts';
import { Stage } from './stage.ts';
import { tunnel } from './tunnel.ts';
import { WALL } from './walls.ts';
import * as words from './words.ts';

/** A part of the night, as the page counts them. */
export interface Part extends Leg {
  /** Pictures it needs before the train may come, the country before it included. */
  kits: string[];
  /** Pictures it shows once they are here: nobody waits for them. */
  later?: string[];
  /** A train comes the other way on the way here from the part before: the kit with its pictures. */
  meets?: string;
  /** How far the reader is, and whether the train stands here. */
  tell?(step: number, here: boolean): void;
  step?(seconds: number, calm: boolean): void;
}

export interface Night {
  kits: string[];
  parts: Part[];
  /** Rows far back and the like: they go along with us everywhere, and each comes out of one kit. */
  dress?: Record<string, () => Thing[]>;
}

const CARD: words.CardWords = ['no redis, one more thing to babysit. postgres is fine', 'You, 14 November', 'Card 8'];

/** The last look of the ride: how far the head has gone out through the window, metres sideways, up and forward. */
export const OUT = { x: 0, y: 0.02, z: -0.62 };
/** The country is painted down to here, as a tangent below the horizon. Where a tall window would show more, the look goes up as it leaves. */
const LOWEST = 0.38;
/** Seconds the head needs for its way out, at least. */
const LEAVING = 1.1;
/** Metres from the eye to the glass. */
const GLASS = 1.12;

/** How far down the card goes when another one is laid on the table, metres, and how long either way takes, seconds. */
const UNDER = 0.3;
const HAND = 0.42;

/** Width and height of the window, and the height that no bar of the browser ever covers, CSS pixels. */
type Size = readonly [w: number, h: number, safe: number];

/** Metres before a stop from which on its words may be read. */
const NEAR = 6;
/** Samples a pixel takes along the way, on a phone and on a slow machine as well. There a picture may have this share of its pixels at least. */
const SHARP = 8;
const SHARP_SMALL = 4;
const SOFT = 3;
const COARSE = 0.5;
/** Milliseconds a frame may take before the picture gives way, and the share it has to win by that. */
const SMOOTH = 24;
const WORTH = 0.85;
/** And those after which it is no use trying, once so many frames took that long. */
const HOPELESS = 150;
const FEW = 6;
/** Times a place is asked for before the first picture is given up. */
const TRIES = 3;
/** Seconds of rest between two new programs, and a frame that is too long for one already. */
const PACED = 0.1;
const LATE = 0.05;

/** Whether the reader asked their browser to fetch only what is needed. */
const thrifty = (): boolean => (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true;
const shapeOf = (lens: Lens): Shape => (lens.tall ? 'tall' : 'wide');
const wait = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms); });
/** One answer that got lost on its way should not cost the reader the whole night. */
async function insist<T>(ask: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try { return await ask(); } catch (error) {
      if (tries === TRIES) throw error;
      await wait(500 * 2 ** tries);
    }
  }
}

export class Ride {
  readonly stage: Stage;
  readonly kits = new Map<string, Kit>();
  readonly small: boolean;
  driver!: Driver;
  night!: Night;
  /** The part of the night that is being read. The train is there or on its way. */
  part = 0;
  /** How far the punch has gone through the card on the table. */
  punch = 0;
  quality = 1;
  /** Whether there is a picture to show: it has come, and the graphics card still has it. */
  shown = false;
  /** For looking at places in any order: all of them stay. */
  hoard = false;
  /** Without a compartment around the window. */
  private readonly bare: boolean;
  private readonly base: string;
  private readonly card: Card;
  private readonly depot = new Depot();
  private readonly ahead = new Rehearsal(this);
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)');
  /** The compartment: its relief, where there is one, and its pictures. */
  private relief: Promise<Relief> | null = null;
  private readonly pictures = new Map<string, Texture>();
  private readonly dressed = new Set<string>();
  private readonly late = new Map<string, { tries: number; at: number }>();
  private cards!: Record<Shape, words.Ticket>;
  private lens!: Lens;
  /** The card on the table, the one that should be there, and how far the hand is that brings it. */
  private lying: words.CardWords | null = CARD;
  private bring: words.CardWords | null = CARD;
  private hand = 1;
  /** The window, and the one the picture is made for: when a phone is turned on its side, the last picture stays until the other compartment is here. */
  private window: Size = [1, 1, 1];
  private size: Size = [1, 1, 1];
  private readonly furnished = new Set<Shape>();
  private furnishing = false;
  private air = 100;
  private fade = 1;
  /** The next picture is another one, not the next moment of the last: whatever is in it is there at once. */
  private anew = true;
  /** How much had come when the last picture was drawn, and whether anything in it is another since then. */
  private drawn = -1;
  private fresh = true;
  private out = 0;
  private outTo = 0;
  private providing = false;
  private stocking = false;
  /** The reader is in another part now: is what is being fetched still needed? */
  private elsewhere = (): void => {};
  private again = 0;
  private sinceTidy = 0;
  /** Seconds since a program was made, and whether the last frame had to make one. */
  private sinceMade = 0;
  private making = false;
  private readonly look = { x: 0, y: 0 };
  private readonly aim = { x: 0, y: 0 };
  private readonly slow: number[] = [];
  /** What the last few frames took. */
  private readonly last: number[] = [];
  private spent = 0;
  /** Milliseconds a frame takes at best, whatever the picture is like; and what it took before the picture began to give way. */
  private pace = SMOOTH;
  private first = 0;
  /** This machine cannot follow a train. */
  private weak = false;
  /** The reader's own pause, and whether what was going on at a stop then still stands as it was. */
  private halted = false;
  private frozen = false;
  /** The train the other way. */
  readonly meeting = new Oncoming();

  /** A ride on this canvas, or none where there is no WebGL 2. `bare`: only the window, for a page that has a table of its own. */
  static on(canvas: HTMLCanvasElement, bare = false): Ride | null {
    try { return new Ride(canvas, new URL('/landing/ride/', location.origin).href, bare); } catch { return null; }
  }

  constructor(canvas: HTMLCanvasElement, base: string, bare = false) {
    this.base = base;
    this.bare = bare;
    this.small = matchMedia(SMALL).matches;
    this.stage = new Stage(canvas);
    this.card = new Card(this.stage.renderer);
    this.card.sharp = this.small ? SHARP_SMALL : SHARP;
    this.calm.addEventListener('change', () => this.wake());
  }

  get paused(): boolean { return this.halted; }
  set paused(on: boolean) { this.halted = on; this.frozen = on && !!this.driver && this.arrived; this.wake(); }

  /** Nothing moves by itself: the reader asked their system, or us, or the machine is too slow. Places then simply change. */
  get still(): boolean { return this.stepwise || this.paused; }
  /** Every place is a picture of its own, with nothing in between: for whoever asked for less motion, and for a machine that cannot follow. */
  private get stepwise(): boolean { return this.calm.matches || this.weak; }

  private lensNow(): Lens { const [w, h, safe] = this.window; return this.bare ? lowLens(w, h) : lensFor(w, h, safe); }

  /** The first picture: the compartment and the place where the reader is. Everything else comes while they look at it. `safe`: height that no bar of the browser ever covers. */
  async open(night: (ride: Ride) => Night, start: number, safe?: number): Promise<void> {
    this.part = start;
    this.card.crew.start();
    this.measure(safe);
    this.size = this.window;
    this.lens = this.lensNow();
    if (!this.bare) this.relief = insist(() => loadRelief(`${this.base}cabin/relief.json`));
    // The boards and the card are painted in the site's own letters.
    await words.fontsReady();
    this.cards = { wide: words.ticket(this.lying ?? CARD, 8, false), tall: words.ticket(this.lying ?? CARD, 8, true) };
    this.night = night(this);
    const set = setHere();
    for (const name of this.night.kits) this.kits.set(name, new Kit(name, this.base, set, this.card, this.depot));
    const { stage } = this;
    await this.gather(start);
    this.driver = new Driver(stage.world, this.night.parts, start, stage.half());
    stage.world.add(stage.world.veil = tunnel(stage, () => this.driver.tunnel, () => stage.world.air(this.driver.train.x)));
    this.show(start);
  }

  /** There is something to see: this part, and what goes along with it. Everything else comes while the reader looks at it. */
  private show(part: number): void {
    for (const name of this.night.parts[part]!.kits) this.dress(name);
    this.shown = true;
    void this.provide();
    this.ahead.start(thrifty() ? this.onward.slice(0, 2) : this.onward);
  }

  /** The night from here to its end, and then what lies before. */
  private get onward(): Part[] { const { part, night: { parts } } = this; return [...parts.slice(part), ...parts.slice(0, part)]; }

  /** Enough for a train that stands at this part: its country, and the compartment. While nothing is drawn, pictures go to the graphics card by the clock, and its programs are made in the meantime. */
  private async gather(at: number): Promise<void> {
    const { stage, lens } = this;
    const part = this.night.parts[at]!;
    const kits = part.kits.map((name) => this.kits.get(name)!);
    this.ahead.start([part], this.relief?.then((relief): (() => Cast) => () => stage.sketch(shapeOf(lens), relief, this.faces)));
    const pumping = setInterval(() => { this.card.pump(LATE); this.ahead.turn(); }, 8);
    try {
      // The graphics card may lose everything in the meantime.
      do await Promise.all([this.furnish(lens), ...kits.map((kit) => insist(async () => { await kit.read(); await kit.load(kit.first); }))]);
      while (!this.furnished.has(shapeOf(lens)) || !kits.every((kit) => kit.has(kit.first)));
    } finally { clearInterval(pumping); }
    this.fit();
  }

  /** What goes along with us everywhere and comes out of this kit. */
  along(name: string): Thing[] {
    const { night, stage, meeting } = this;
    return night.dress?.[name]?.() ?? (night.parts.some((p) => p.meets === name) ? oncoming(stage, this.kits.get(name)!, meeting, () => stage.world.air(this.driver.train.x)) : []);
  }

  private dress(name: string): void {
    if (this.dressed.has(name)) return;
    this.dressed.add(name);
    this.stage.world.add(...this.along(name));
  }

  /** The places whose pictures should be here: this one, the next, and the one before. */
  private get around(): string[] {
    const { part, night } = this;
    const parts = (this.hoard ? [...night.parts.keys()] : [part, part + 1, part - 1]).flatMap((i) => night.parts[i] ?? []);
    return [...new Set([...parts.flatMap((p) => p.kits), ...parts.flatMap((p) => p.later ?? [])])];
  }

  private wanted(): [name: string, steps: Step[]] | null {
    if (!this.shown) return null;
    const now = performance.now();
    for (const name of this.around) {
      if ((this.late.get(name)?.at ?? 0) > now) continue;
      const kit = this.kits.get(name)!;
      const list = (['stop', 'go'] as const).filter((step) => !kit.parts.size || (!kit.has([step]) && [...kit.parts.values()].some((p) => p.step === step)));
      if (list.length) return [name, list];
    }
    return null;
  }

  /** What the reader may need next is fetched, one place after the other. A place that does not come is asked for again; the train waits for it. */
  private async provide(): Promise<void> {
    if (this.providing) return;
    this.providing = true;
    try {
      for (let job = this.wanted(); job; job = this.wanted()) {
        const [name, steps] = job;
        // Where the graphics card has lost everything nothing has come, although nobody waits any more.
        const come = this.kits.get(name)!.load(steps).then(() => { this.late.delete(name); if (this.shown) this.dress(name); }, (error: unknown) => {
          const tries = (this.late.get(name)?.tries ?? 0) + 1;
          if (tries === 1 && this.shown) console.warn(`${name} did not come, trying again`, error);
          this.late.set(name, { tries, at: performance.now() + Math.min(30_000, 700 * 2 ** tries) });
        });
        // Whoever has gone elsewhere does not wait for it.
        await Promise.race([come, new Promise<void>((done) => { this.elsewhere = () => { if (!this.around.includes(name)) done(); }; })]);
      }
    } finally { this.providing = false; }
    clearTimeout(this.again);
    const next = Math.min(...this.around.map((name) => this.late.get(name)?.at ?? Infinity));
    if (Number.isFinite(next)) this.again = window.setTimeout(() => void this.provide(), Math.max(50, next - performance.now()));
    else void this.stock();
  }

  /** While nobody waits for anything the rest of the night is fetched: later the train does not depend on the network. Nothing of it is unpacked before its time. */
  private async stock(): Promise<void> {
    if (this.stocking || thrifty()) return;
    this.stocking = true;
    const free = (): boolean => this.shown && !this.providing;
    // What has to give way to something more urgent comes in another round.
    for (let whole = false; !whole && free();) {
      whole = true;
      for (const name of new Set(this.onward.flatMap(({ kits, later = [] }) => [...kits, ...later]))) {
        if (!free()) break;
        const kit = this.kits.get(name)!;
        await kit.read().catch(() => {});
        for (const url of kit.files) if (free() && !(await this.depot.ahead(url))) whole = false;
      }
    }
    this.stocking = false;
  }

  /** Places far from the reader give the graphics card its memory back, once nothing of theirs stands on the line. */
  private tidy(): void {
    const keep = this.around;
    for (const [name, kit] of this.kits) if (kit.sheets.size && !keep.includes(name) && !uses(this.stage.world, kit)) kit.dispose();
  }

  /** The graphics card lost everything. The page shows a finished picture until `restore` is done. */
  lose(): void {
    this.shown = false;
    this.anew = true;
    this.ahead.stop();
    for (const kit of this.kits.values()) kit.dispose();
    for (const picture of this.pictures.values()) picture.dispose();
    this.pictures.clear();
    this.furnished.clear();
    this.stage.lose();
    this.card.lose();
  }

  async restore(part: number): Promise<void> {
    this.card.back();
    // A program that was made in the meantime is none.
    this.ahead.stop();
    if (!this.driver) return;
    this.part = part;
    await this.gather(part);
    this.driver.jump(part);
    this.show(part);
  }

  /** The card on the table, as either window shows it. */
  private get faces(): Record<Shape, Texture> { return { wide: this.cards.wide.texture, tall: this.cards.tall.texture }; }

  /** The compartment for this shape of window, or the ice on the pane alone where there is none. */
  private async furnish(lens: Lens): Promise<void> {
    const shape = shapeOf(lens);
    const relief = await this.relief;
    const list: [name: string, file: string][] = relief ? pictures(relief.parts, shape, this.empties) : [['ice', 'frost.webp']];
    const missing = (): typeof list => list.filter(([name]) => !this.pictures.has(name));
    // The graphics card may lose them again, one that has come already or one on its way.
    while (missing().length) await Promise.all(missing().map(([name, file]) => insist(() => this.picture(name, `${this.base}cabin/${file}`))));
    this.furnished.add(shape);
    if (relief) this.stage.furnish({ relief, pictures: this.pictures, card: this.faces }); else this.stage.glaze(this.pictures.get('ice')!);
  }

  private async picture(name: string, url: string): Promise<void> {
    try {
      const picture = await this.card.take(await this.depot.need(url));
      // Whoever turns their phone meanwhile may have asked for it twice.
      if (picture && this.pictures.has(name)) picture.dispose(); else if (picture) this.pictures.set(name, picture);
    } catch (error) {
      // What came may be damaged: then it is asked for anew.
      this.depot.drop(url);
      throw error;
    }
  }

  private measure(safe?: number): void {
    const { clientWidth: w, clientHeight: h } = this.stage.renderer.domElement;
    if (w && h) this.window = [w, h, Math.min(h, safe ?? h)];
  }

  /** The window may have another size. */
  resize(safe?: number): void {
    this.measure(safe);
    if (this.driver && this.window.some((v, i) => v !== this.size[i])) this.reshape();
  }

  private reshape(): void {
    const { driver } = this;
    const { parts } = this.night;
    const lens = this.lensNow();
    // Turned on its side: the last picture stays until the other compartment is here, however long that takes.
    if (!this.bare && !this.furnished.has(shapeOf(lens))) {
      if (this.furnishing) return;
      this.furnishing = true;
      void this.furnish(lens).catch(() => wait(3000)).then(() => { this.furnishing = false; this.reshape(); });
      return;
    }
    const near = parts.slice(Math.max(0, driver.leg - 1), driver.leg + 2);
    const before = near.map((p) => p.stop ?? 0);
    this.size = this.window;
    this.lens = lens;
    const moved = near.some((p, i) => Math.abs((p.stop ?? 0) - before[i]!) > 1e-3);
    this.fit();
    driver.look(this.stage.half());
    if (!moved) return;
    // A window of another shape stands somewhere else in the same place: the line is laid anew around it. The place the train is going to may not be here yet; then it goes there once more from the last one.
    const { here } = driver;
    driver.jump([driver.leg, Math.round(here), Math.floor(here), Math.ceil(here)].find((i) => parts[i]?.specs[0]!.ready()) ?? driver.leg, true);
    this.blink();
    this.anew = true;
  }

  private fit(): void {
    const [w, h] = this.size;
    this.stage.resize(w, h, Math.min(devicePixelRatio, this.small ? 2 : 1.75) * this.quality, this.lens);
    this.stage.setSnow(this.small ? 0.55 : 1);
    this.wake();
  }

  /** Where the train stands at a stop, metres right of where the picture was taken. */
  get stop(): number { return this.lens.stop; }

  /** See `Lens`. */
  get narrow(): number { return this.lens.narrow; }

  /** Lays this card on the table, or none. It comes from below, the way it went; before the first picture it simply lies there. */
  lay(card: words.CardWords | null): void {
    if (card && this.bring && card.every((line, i) => line === this.bring![i])) return;
    this.bring = card;
    this.news = true;
    if (!card) this.empties = true;
    if (!this.driver) this.lying = card;
  }
  /** Whether the table is ever empty: the pictures of that are only fetched where they are needed. */
  private empties = false;

  /** Whether the card that should be there lies there. */
  get laid(): boolean { return this.lying === this.bring && (this.hand === 1 || !this.lying); }

  private table(seconds: number): void {
    const way = this.lying === this.bring ? 1 : -1;
    if (way < 0 && !this.lying) this.hand = 0;
    this.hand = this.still ? (way > 0 ? 1 : 0) : Math.min(1, Math.max(0, this.hand + (way * seconds) / HAND));
    if (this.hand > 0 || way > 0) return;
    this.lying = this.bring;
    if (this.lying) for (const card of Object.values(this.cards)) card.say(this.lying);
    if (this.still) this.hand = 1;
  }

  /** Where the hand is, -1 to 1 from the middle of the window. */
  pointer(x: number, y: number): void { this.aim.x = x; this.aim.y = y; }

  /** Something else is told at this stop: what stood still for a pause gives way to it. */
  thaw(): void { this.frozen = false; this.news = true; }

  /** Nothing moves by itself, and the reader has left for a place that is still on its way: the one they see is not worth another picture. */
  private get gone(): boolean { return this.still && !!this.driver && this.driver.leg !== this.part; }

  /** How far the reader was a moment ago. */
  private read = 0;
  /** The words of a stretch at night have been on the glass since the reader came to it: a train that only turns round beyond its edge does not take them away. */
  private said = false;

  /** The reader is at this part of the night, this far into it. `haste`: how much faster than its timetable the train should come. */
  tell(part: number, step: number, haste = 1): void {
    const { driver, night } = this;
    const other = part !== this.part;
    if (other) { this.part = part; this.said = false; this.elsewhere(); void this.provide(); }
    else if (step > this.read) driver.onward();
    if (other || step !== this.read) this.thaw();
    this.read = step;
    if (!this.still) driver.go(part, haste);
    else if (!this.arrived && !(this.runs && this.there) && night.parts[part]!.specs[0]!.ready()) {
      driver.jump(part);
      this.blink();
    }
    night.parts.forEach((p, i) => p.tell?.(i < part ? PAST : i > part ? -1 : step, i === part && this.arrived));
  }

  /** How far out of the window the reader wants to be, 0 to 1, and how far they are. */
  set leave(share: number) { this.outTo = share; }
  get left(): number { return this.out; }

  /** Where the upper edge of the glass is, CSS pixels from the top of the picture. It goes up and away as the head goes out. */
  get brow(): number {
    const { f, scale, cy } = this.lens;
    const [, y, , half] = PLANS[shapeOf(this.lens)].pane;
    const out = smooth(this.out);
    return cy + this.lift(OUT.z * out) - ((y + half - SHOT.eye - OUT.y * out) * f * scale) / (GLASS + OUT.z * out);
  }

  /** Whether it is light outside in this part of the night: words on the glass are dark then. */
  bright(part: number): boolean {
    const { day, sun } = this.night.parts[part]!.specs[0]!.air;
    return Math.max(...day, ...sun) > 0.05;
  }

  /** Whether the sun shines in where the train is right now: words that stay on the glass all the way are dark then. */
  get sunny(): boolean { return this.stage.world.air(this.driver.train.x).sun[0] > 0.9 * SUNRISE.sun[0]; }

  /** Close enough to its stop for the story here to begin. */
  get arrived(): boolean {
    const { driver } = this;
    const at = driver.mark(driver.leg);
    return driver.leg === this.part && at !== undefined && !driver.tunnel && Math.abs(at - driver.train.x) < 0.3;
  }

  /** Whether the part that is being read is in the window: its stop close by, or its country all around. While a train goes by outside nobody could read. */
  get there(): boolean {
    const { driver, part } = this;
    if (driver.leg !== part || driver.tunnel || this.meeting.seen(driver.train.x, this.stage.half())) return false;
    const away = driver.away(part);
    return away !== undefined && (this.said || away < (this.runs ? 0.01 : NEAR));
  }

  /** Whether the train only passes through this part of the night. */
  private get runs(): boolean { return this.night.parts[this.part]!.stop === undefined; }

  /** One step of time. Drawing is another matter: see `draw`. */
  step(seconds: number): void {
    this.card.pump(seconds);
    // What the train will come to is made ready while nothing else is to be done. A machine that is late already does not get any later by it, and the time that the last one took is no rest.
    if (!this.making) this.sinceMade += seconds;
    this.making = this.sinceMade > PACED && !this.card.waiting && (this.still || seconds < LATE) && this.ahead.turn();
    if (this.making) this.sinceMade = 0;
    this.fade = Math.min(1, this.fade + seconds / 0.45);
    this.said = this.runs && !this.bright(this.part) && this.there;
    this.meet(seconds);
    if (!this.still) {
      this.driver.move(seconds);
      this.air += seconds;
      const k = 1 - Math.exp(-seconds / 0.26);
      // The head follows the hand, and breathes a little on its own.
      this.look.x += (this.aim.x * 0.034 + 0.004 * Math.sin(this.air * 0.43) - this.look.x) * k;
      this.look.y += (-this.aim.y * 0.016 + 0.0025 * Math.sin(this.air * 0.71 + 1) - this.look.y) * k;
    }
    // The way out of the window follows the hand on the wheel, but never faster than a person leans forward.
    const { goal } = this;
    const most = seconds / LEAVING;
    if (!this.stepwise) {
      this.out += Math.max(-most, Math.min(most, (goal - this.out) * (1 - Math.exp(-seconds / 0.14))));
      if (Math.abs(goal - this.out) < 1e-4) this.out = goal;
    } else if (this.out !== goal) { this.out = goal; this.blink(); }
    this.table(seconds);
    if (!this.frozen) for (const p of this.night.parts) p.step?.(this.paused ? 0 : seconds, this.still);
    this.sinceTidy += seconds;
    if (this.sinceTidy > 2) { this.sinceTidy = 0; this.tidy(); }
  }

  /** The other train comes between two places, on the way there only, while we run freely. It goes at once where nothing moves, and unseen in the dark. */
  private meet(seconds: number): void {
    const { driver, meeting, night } = this;
    if (this.still || driver.dark) {
      if (meeting.on && !driver.dark) this.blink();
      meeting.clear();
      driver.beside = false;
      return;
    }
    const { meets } = night.parts[driver.leg]!;
    meeting.beside(driver, !!meets, !!meets && this.dressed.has(meets) && this.kits.get(meets)!.has(['go']), seconds, this.stage.half());
  }

  /** How far out the head may be now. Where nothing moves the last look is another picture. */
  private get goal(): number {
    const to = this.arrived || (this.runs && this.there) ? this.outTo : 0;
    return this.stepwise ? Math.round(to) : to;
  }

  /** How far the look goes up while the head goes out, CSS pixels: early enough that nobody sees where the ground ends, and never so far that the wall above the window does. */
  private lift(z: number): number {
    const { far, scale, cy, tall } = this.lens;
    const ground = Math.max(0, this.size[1] - cy - LOWEST * far * scale) * smooth(-z / 0.2);
    return tall ? Math.min(ground, ((SHOT_TALL.yc + 60) / (1 + z / 1.05) - SHOT_TALL.yc - LOW.tall) * scale) : ground;
  }

  /** Something in the picture is another now. */
  wake(): void { this.fresh = true; }
  /** Something else is told, or lies on the table: worth a picture to a reader who is still here. */
  private news = false;

  /** The picture is another one altogether: it comes up out of the dark, where that does not take longer than a glance. */
  private blink(): void { this.fade = this.weak ? 1 : 0; this.wake(); }

  /**
   * Draws what there is to see. Where nothing moves by itself that is only what has changed: a machine without a graphics card
   * that drew the old picture all the while would need ten times as long to get the new one.
   */
  refresh(): void {
    if (this.news && !this.gone) this.wake();
    this.news = false;
    const going = !this.still || this.busy;
    if (!going && !this.fresh) return;
    // How a change ends is worth a look as well.
    this.fresh = going;
    this.draw();
  }

  draw(): void {
    const { train, tunnel: wall } = this.driver;
    const t = this.air;
    const speed = this.still ? 0 : train.v;
    const roll = Math.min(1, Math.abs(speed) / 1.4);
    const fast = Math.min(1, Math.abs(speed) / 9);
    // The rails end every twelve and a half metres: two axles, two soft knocks.
    const joint = ((train.x % 12.5) + 12.5) % 12.5;
    const knock = (d: number): number => (d < 0 ? 0 : Math.exp(-d / 0.5) * Math.sin(d * 5));
    const out = smooth(this.out);
    const { meeting } = this;
    const eyes = {
      // The air between two trains pushes the whole carriage aside: near things move against far ones, and a little down on that side.
      x: this.look.x + 0.5 * meeting.sway + roll * 0.0010 * Math.sin(t * 23.1) + fast * 0.0032 * Math.sin(t * 2.7) * Math.sin(t * 0.61 + 1) + OUT.x * out,
      y: this.look.y + roll * (0.0016 * Math.sin(t * 31.7) + 0.0011 * Math.sin(t * 13.3 + 1)) * (0.6 + 0.4 * fast) + fast * 0.0016 * (knock(joint) + knock(joint - 2.4)) + 0.35 * meeting.sway + OUT.y * out,
      z: meeting.sway + OUT.z * out,
      up: this.lift(OUT.z * out),
    };
    this.cards[shapeOf(this.lens)].punch(this.punch);
    const view = this.stage.half();
    const half = view * WALL;
    const covered = wall ? Math.max(0, Math.min(half, wall.to) - Math.max(-half, wall.from)) / (2 * half) : 0;
    const near = (1 - 0.9 * covered) * (1 - 0.7 * meeting.cover(train.x, view)) * this.stage.world.shade(train.x);
    this.stage.draw(train.x, speed, t, eyes, { dark: this.driver.dark || this.anew, calm: this.still && !this.frozen, fade: smooth(this.fade), near, glow: meeting.light(train.x), mirror: 1 - smooth(this.out * 2), card: this.lying ? [UNDER * (1 - smooth(this.hand)), 1 - smooth(this.hand * 1.5)] : [UNDER, 1] });
    this.anew = false;
    this.drawn = this.come;
  }

  /**
   * Keeps the picture smooth on slow machines: softer in motion, then fewer pixels, rather than fewer frames. `ms`: what the last frame took.
   * Where that wins nothing, something else sets the pace, a saving mode perhaps: then the picture may as well be sharp.
   */
  watch(ms: number): void {
    // The page was somewhere else: that says nothing about the next frames.
    if (ms > 4000) return;
    // One frame after the other would take too long even as coarse as can be. A card that only takes in something new has quick ones in between.
    this.last.push(ms);
    if (this.last.length > FEW) this.last.shift();
    if (this.last.length === FEW && Math.min(...this.last) * (COARSE / this.quality) ** 2 > HOPELESS) { this.giveIn(); return; }
    if (this.card.waiting || this.making) return;
    this.slow.push(ms);
    this.spent += ms;
    if (this.slow.length < 50 && (this.slow.length < 6 || this.spent < 2500)) return;
    this.slow.sort((a, b) => a - b);
    const middle = this.slow[this.slow.length >> 1]!;
    this.slow.length = this.spent = 0;
    if (middle < this.pace) { this.first = 0; return; }
    this.first ||= middle;
    if (this.card.sharp > SOFT) { this.card.sharp = SOFT; if (middle < 48) return; }
    if (this.quality > COARSE) { this.quality = Math.max(COARSE, this.quality * (middle < 48 ? 0.7 : 0.6)); this.last.length = 0; this.fit(); }
    else if (middle > HOPELESS) this.giveIn();
    else if (middle > this.first * WORTH) {
      this.pace = middle * 1.25;
      this.first = 0;
      this.sharpen();
    }
  }

  /** No graphics card worth the name: one place after the other, without the way between them. So few pictures may as well be sharp. */
  private giveIn(): void { this.weak = true; this.sharpen(); }

  private sharpen(): void {
    this.card.sharp = this.small ? SHARP_SMALL : SHARP;
    this.quality = 1;
    this.fit();
  }

  /** Everything that has arrived goes to the graphics card at once. For stills and tests. */
  flush(): void { this.card.pump(Infinity); }

  /** Whether pictures that should be here are still on their way. */
  get loading(): boolean { return this.providing || this.card.waiting > 0; }

  /** Counts what has come or gone of all that stands outside now, and the compartments. A picture with half of it is not worth drawing. */
  private get come(): number {
    const { kits } = this.night.parts[this.driver.leg]!;
    let n = this.furnished.size;
    for (const [name, kit] of this.kits) if (kits.includes(name) || uses(this.stage.world, kit)) n += kit.whole;
    return n;
  }

  /** Whether the picture is still changing where nothing moves by itself. What is only on its way changes nothing yet. */
  private get busy(): boolean { return (!this.gone && this.come !== this.drawn) || this.fade < 1 || this.out !== this.goal; }
}
