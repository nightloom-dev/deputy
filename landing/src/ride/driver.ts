/**
 * Decides where the train goes and what country comes next. The reader picks the place by scrolling; the driver lays the
 * line ahead, always out of sight, and brings the train there. Far jumps go through a tunnel.
 * No drawing here, so it can be tested step by step.
 */
import { type Goal, HARD, LAG, Train } from './train.ts';
import { WALL, WING } from './walls.ts';
import { type Block, type Spec, World } from './world.ts';

/** A part of the night: a stop, or a stretch that goes on as long as somebody reads. */
export interface Leg {
  /** Where the train stops, metres from the block's mark; none on a stretch. */
  stop?: number;
  /** Metres a second it runs here, or on the way here. */
  speed: number;
  /** A stretch may set the pace itself once its country is all around: metres a second, forward or back. */
  pace?(): number;
  /** The stop's own block, or the blocks of the stretch in turn. */
  specs: Spec[];
  /** What lies between the leg before and this one. */
  before: Spec[];
  /** The country beyond the last stop of all. */
  after?: Spec[];
}

export interface Tunnel {
  /** Where the wall begins and ends, metres from the carriage. */
  from: number;
  to: number;
  /** How far we have come along it. */
  run: number;
  /** Whether the new part of the line is already laid beyond it. */
  through: boolean;
}

const PUSH = 4.2;
const BRAKE = 3.6;
/** Metres a second between two places, and while the next one is not laid yet. */
const ROAD = 13;
const WAIT = 9;
/** Metres kept laid beyond the window: more than the train needs to stop. */
const AHEAD = 30;
/** What lies this far beyond the window can be laid anew without anybody seeing it. */
const UNSEEN = 3;
/** Farther than this nobody waits for a train: the line is laid anew, closer. */
const FAR = 120;
/** Nor for one that would have to pass this much country again before the place behind it may come: then the way back is a tunnel. */
const AGAIN = 100;
/** Metres of tunnel wall that must have gone by before the light may come back. */
const DARK = 9;
/** Metres a second in there; and where the place has come but not the country before it: then it creeps on, so many metres at most. */
const TUNNEL = 15;
const CREEP = 5;
const PATIENCE = 60;
/** A way longer than this is run faster, up to so many times: a river may lie before the next stop, and nobody should wait for it. */
const LONG = 130;
const RUSH = 1.5;

/** Metres in which it comes to a stand from this speed. */
const halting = (v: number): number => (v * v) / (2 * BRAKE) + v * 0.4;

/** `at` is the place on the route: a whole number is a leg's own block, a half lies between two of them. */
interface Laid { block: Block; at: number; turn: number }
interface Coming { specs: Spec[]; at: number; turn: number }

export class Driver {
  readonly world: World;
  readonly train: Train;
  readonly legs: Leg[];
  tunnel: Tunnel | null = null;
  /** The leg the train is going to or already in. */
  leg: number;
  /** The train may not go on for now. */
  held = false;
  /** How often the line was laid anew from its first block on: what stood on the old one is gone. */
  line = 0;
  /** Another train goes by beside us: who wants to go back waits until it is past, or it would go along with us for a long time. */
  beside = false;
  private half: number;
  private readonly laid: Laid[] = [];
  private way: 1 | -1 = 1;
  /** The reader reads on where the train runs back. */
  private turn = false;
  private gone = 0;
  /** In the dark: how far it has come since the place itself is here, but not the country before it; null where nothing is missing. */
  private alone: number | null = null;
  private next: number | null = null;
  /** How much faster than its timetable the train goes, and how much faster this way is run because it is long: 0 while that is not known. */
  private haste = 1;
  private rush = 0;
  /** The line is laid from its first block on, or seen from another place: nobody has seen this country yet. */
  private anew = false;
  private readonly onDark: () => void;

  constructor(world: World, legs: Leg[], start: number, half: number, onDark: () => void = () => {}) {
    this.world = world;
    this.legs = legs;
    this.half = half;
    this.leg = start;
    this.onDark = onDark;
    this.train = new Train(0);
    this.found(start);
    this.train.put(this.mark(start) ?? 0);
    this.extend();
  }

  /** The window changed: a wider one sees farther along the line. */
  look(half: number): void { this.half = half; this.anew = true; this.extend(); }

  /** Where the train stops on this leg, if its block is laid: the nearest one. */
  mark(leg: number): number | undefined {
    const { stop } = this.legs[leg]!;
    if (stop === undefined) return undefined;
    let best: number | undefined;
    for (const l of this.laid) {
      if (l.at !== leg) continue;
      const at = l.block.mark + stop;
      if (best === undefined || Math.abs(at - this.train.x) < Math.abs(best - this.train.x)) best = at;
    }
    return best;
  }

  /** Where on the route the train is now. */
  get here(): number {
    const { x } = this.train;
    return (this.laid.find((l) => l.block.to >= x) ?? this.laid[this.laid.length - 1]!).at;
  }

  /** Metres from the train to this leg: to its stop, or to where the country of a stretch is all around. Not known while it is not laid. */
  away(leg: number): number | undefined {
    const { x } = this.train;
    const at = this.mark(leg);
    if (at !== undefined) return Math.abs(at - x);
    if (this.legs[leg]!.stop !== undefined) return undefined;
    const marks = this.laid.filter((l) => l.at === leg).map((l) => l.block.mark);
    return marks.length ? Math.max(Math.min(...marks) - x, x - Math.max(...marks), 0) : undefined;
  }

  /** The most it does on this way, metres a second. */
  get top(): number { return this.legs[this.leg]!.speed * this.haste * (this.rush || 1); }

  goal(): Goal {
    const goal = this.aim();
    const { x, v } = this.train;
    // Nothing lies beyond the first place and the last. Whoever thinks better of it on the way in turns round at the stop, not behind it.
    const end = v < 0 ? this.mark(0) : this.mark(this.legs.length - 1);
    if (end === undefined || goal.stop !== undefined || goal.speed * v > 0 || (this.tunnel && !this.tunnel.through)) return goal;
    const left = (end - x) * Math.sign(v) - Math.abs(v) * LAG;
    return { ...goal, brake: Math.min(HARD, Math.max(goal.brake, (v * v) / (2 * Math.max(left, 0.01)))) };
  }

  private aim(): Goal {
    const leg = this.legs[this.leg]!;
    const { haste } = this;
    const inside = !!this.tunnel && !this.tunnel.through;
    const stop = inside ? undefined : this.mark(this.leg);
    // Stopped by hand it stands where it can, but never beyond the stop it was coming to.
    if (this.held) return { ...(stop === undefined ? {} : { stop }), speed: 0, push: PUSH, brake: BRAKE * haste };
    if (inside) return { speed: this.way * (this.alone === null ? TUNNEL : CREEP), push: 6, brake: this.train.v * this.way < 0 ? 6 : BRAKE };
    if (this.beside && this.way < 0) return { speed: 0, push: PUSH, brake: BRAKE };
    if (stop !== undefined) return { stop, speed: this.top, push: PUSH * haste, brake: BRAKE * haste };
    if (this.paced) return { speed: leg.pace!(), push: 2.6, brake: 2.6 };
    // Where the line ends the train waits for the pictures of what comes next.
    const end = this.way > 0 ? this.world.right - this.sight : this.world.left + this.sight;
    if ((end - this.train.x) * this.way < AHEAD - 6) return { stop: end, speed: WAIT, push: PUSH, brake: BRAKE };
    // It hurries to a stretch, and takes the pace of that stretch by the time it is there.
    const away = this.away(this.leg);
    const pace = leg.stop !== undefined ? WAIT : away === 0 ? leg.speed : Math.min(ROAD * haste, Math.sqrt(leg.speed ** 2 + 1.6 * BRAKE * (away ?? FAR)));
    return { speed: this.way * pace, push: PUSH * (away === 0 ? 0.8 : haste), brake: BRAKE };
  }

  /** Whether the stretch we are on sets the pace: once its country is all around and goes on ahead. */
  get paced(): boolean { return !!this.legs[this.leg]!.pace && this.way > 0 && !(this.tunnel && !this.tunnel.through) && this.away(this.leg) === 0; }

  /**
   * On a stretch the train may go either way, but only where the stretch goes on. Other country that lies too close ahead to be taken up unseen:
   * it runs back until that is out of sight. The same behind us: it goes on ahead.
   */
  private steer(): void {
    const { leg, laid } = this;
    if (this.tunnel || this.legs[leg]!.stop !== undefined || !laid.some((l) => l.at === leg)) return;
    if (laid[laid.length - 1]!.at !== leg) this.way = -1;
    else if (this.turn || laid[0]!.at !== leg || this.legs[leg]!.pace) { this.turn = false; this.way = 1; }
  }

  private get sight(): number { return World.view(this.half) + UNSEEN; }

  /** Whether nothing of a block at this end of the line can be seen, not even `more` metres farther on. */
  private unseen({ spec, from, to }: Block, side: 1 | -1, more = 0): boolean {
    const { x } = this.train;
    const [left, right] = World.sight(spec, this.half);
    return side > 0 ? from > x + left + UNSEEN + more : to < x - right - UNSEEN - more;
  }

  get standing(): boolean {
    return this.mark(this.leg) !== undefined && !(this.tunnel && !this.tunnel.through) && this.train.standing(this.goal());
  }

  /** The reader went to another part of the night. `haste`: how much faster than the timetable they would like to be there. */
  go(leg: number, haste = 1): void {
    this.haste = haste;
    // Nobody leaves before the pictures for the way are here.
    if (leg !== this.leg && this.standing && !this.open(leg)) return;
    // One tunnel at a time: just out of one, the train first leaves it behind.
    this.next = this.tunnel?.through ? leg : null;
    if (leg === this.leg || this.next !== null) return;
    const onward = leg > this.leg;
    this.leg = leg;
    this.rush = 0;
    this.turn = false;
    if (this.tunnel) return;   // still in the dark: it will come out at the new place
    const at = this.mark(leg);
    if (at !== undefined && Math.abs(at - this.train.x) < FAR) { this.way = at < this.train.x ? -1 : 1; return; }
    const { here } = this;
    if (leg !== here) this.way = leg < here ? -1 : 1;
    // It was about to go back and has not left this stretch yet.
    else if (onward) this.turn = this.way < 0;
    if (Math.abs(leg - here) > 1.4) this.tunnel = this.wall();
    else this.summon();
  }

  /** Whether the train can leave the stop it stands at: this place is all here, and something of the country on the way. Farther on lies a tunnel. */
  private open(leg: number): boolean {
    const { here, legs } = this;
    if (!legs[this.leg]!.specs[0]!.ready()) return false;
    if (Math.abs(leg - here) > 1.4) return true;
    const between = this.between((leg + here) / 2);
    return (between.length ? between : legs[leg]!.specs).some((s) => s.ready());
  }

  /** The reader reads on. A train that runs back over this stretch turns round and comes along. */
  onward(): void { this.turn = this.way < 0 && this.legs[this.leg]!.stop === undefined; }

  private wall(): Tunnel {
    this.gone = 0;
    this.alone = null;
    const edge = this.edge + WING;
    return this.way > 0 ? { from: edge, to: 1e6, run: 0, through: false } : { from: -1e6, to: -edge, run: 0, through: false };
  }

  /** The tunnel wall is close: it covers the window as soon as it covers this much. */
  private get edge(): number { return this.half * WALL + 0.3; }

  /** Whether the wall covers the whole window. */
  get dark(): boolean {
    const t = this.tunnel;
    return !!t && t.from <= -this.edge && t.to >= this.edge;
  }

  /** Where the place we go to is not in reach, the line beyond the window is taken up and laid again, shorter. */
  private summon(): void {
    const at = this.mark(this.leg);
    const { x, v } = this.train;
    if (at !== undefined && Math.abs(at - x) < FAR) return;
    const { way, half } = this;
    const { stop, specs: [place] } = this.legs[this.leg]!;
    const between = this.between(this.leg - way * 0.5);
    if (!place!.ready() || (between.length && !between.some((s) => s.ready()))) return;
    // What comes instead may be seen from farther away than what lies here now: then more of that stays.
    const more = Math.max(...[...between, place!].map((s) => World.sight(s, half)[way > 0 ? 0 : 1])) - World.view(half);
    const last = (): Laid => this.laid[way > 0 ? this.laid.length - 1 : 0]!;
    while (this.laid.length > 1 && this.unseen(last().block, way, more)) this.take(way);
    const there = (): boolean => this.laid.some((l) => l.at === this.leg);
    if (way < 0 && stop !== undefined && !there() && x - this.world.left > AGAIN) {
      // Whoever only looked back for a moment is not taken through the dark for it: first the train turns round.
      if (v < 0) this.tunnel = this.wall();
      return;
    }
    for (let i = 0; i < 12 && !there(); i++) this.lay(way);
    // Everything is here, and yet nobody could miss it coming: the line ends in a tunnel.
    if (way > 0 && !there() && between.every((s) => s.ready()) && !this.coming(way)) this.tunnel = this.wall();
  }

  /** Whether nobody would see these blocks come at this end of the line, one behind the other: the woods far up a river are in the window before the river is. */
  private hidden(specs: Spec[], side: 1 | -1): boolean {
    let off = side > 0 ? this.world.right - this.train.x : this.train.x - this.world.left;
    return this.anew || specs.every((spec) => {
      const free = off > World.sight(spec, this.half)[side > 0 ? 0 : 1];
      off += spec.left + spec.right;
      return free;
    });
  }

  private take(side: 1 | -1): void { this.world.cut((side > 0 ? this.laid.pop()! : this.laid.shift()!).block); }

  private put(spec: Spec, at: number, turn: number, side: 1 | -1): void {
    const l = { block: this.world.lay(spec, side), at, turn };
    if (side > 0) this.laid.push(l); else this.laid.unshift(l);
  }

  /** The first block of a new line. */
  private found(leg: number): void {
    this.laid.length = 0;
    this.world.clear();
    this.line++;
    this.anew = true;
    this.put(this.legs[leg]!.specs[0]!, leg, 0, 1);
  }

  /** Whether the ground at this end of the line is out of the window. */
  private clear(side: 1 | -1): boolean {
    const { x } = this.train;
    const view = World.view(this.half);
    return this.anew || (side > 0 ? this.world.right > x + view : this.world.left < x - view);
  }

  /** What the line goes on with at this end, one after the other. Nothing where no pictures are ready, or somebody would see it come. */
  private coming(side: 1 | -1): Coming | null {
    if (!this.clear(side)) return null;
    const { legs } = this;
    const end = this.laid[side > 0 ? this.laid.length - 1 : 0]!;
    const whole = Number.isInteger(end.at);
    const again = (specs: Spec[], at: number): Coming | null => {
      const from = end.at === at ? end.turn + 1 : 0;
      for (let i = 0; i < specs.length; i++) {
        const spec = specs[(from + i) % specs.length]!;
        if (spec.ready() && this.hidden([spec], side)) return { specs: [spec], at, turn: from + i };
      }
      return null;
    };
    const place = (leg: number): Coming | null => { const spec = legs[leg]?.specs[0]; return spec?.ready() && this.hidden([spec], side) ? { specs: [spec], at: leg, turn: 0 } : null; };
    // A stretch goes on until the reader does, and until the pictures of what comes next are here.
    const more = (): Coming | null => (whole && legs[end.at]!.stop === undefined ? again(legs[end.at]!.specs, end.at) : null);
    if (whole && legs[end.at]!.stop === undefined && (this.leg - end.at) * side <= 0) return more();
    const at = whole ? end.at + side * 0.5 : end.at;
    const order = side > 0 ? this.between(at) : [...this.between(at)].reverse();
    /** All of it at once, if the place behind it can come unseen as well: the houses of a town are seen from far over the fields. */
    const way = (specs: Spec[], turn: number): Coming | null => (this.hidden([...specs, ...(legs[at + side * 0.5]?.specs.slice(0, 1) ?? [])], side) ? { specs, at, turn } : more() ?? again(order, at));
    if (whole) return (!order.length ? place(end.at + side) : order.every((s) => s.ready()) ? way(order, 0) : again(order, at)) ?? more();
    // The rest of it may have been taken up: the edge of a wood is there on the way back as well.
    const rest = end.turn < order.length ? order.slice(order.map(({ name }) => name).lastIndexOf(end.block.spec.name) + 1) : [];
    if (rest.length && rest.every((s) => s.ready())) return way(rest, order.length - rest.length);
    return place(at + side * 0.5) ?? again(order, at);
  }

  /** One more piece of line at this end. */
  private lay(side: 1 | -1, next = this.coming(side)): void { next?.specs.forEach((spec, i) => this.put(spec, next.at, next.turn + i, side)); }

  private between(at: number): Spec[] {
    return this.legs[at + 0.5]?.before ?? this.legs[this.legs.length - 1]!.after ?? [];
  }

  /** Line enough on both sides, and none kept that nobody will miss. */
  private extend(): void {
    const { x } = this.train;
    const view = World.view(this.half);
    const stretch = this.legs[this.leg]!.stop === undefined && !this.tunnel;
    /** Metres from which one sees a block that comes at this end. */
    const sight = (spec: Spec, side: 1 | -1): number => World.sight(spec, this.half)[side > 0 ? 0 : 1];
    // Before a tunnel nothing is taken up: hills are seen from farther away than the ground, and it will all be laid anew in the dark.
    /** Metres the train still runs to this side if it has to turn round. */
    const run = (side: 1 | -1): number => halting(Math.max(0, this.train.v * side));
    if (stretch) {
      // On a stretch the stops we have left are taken up once they are out of sight, so it can go on either way.
      const far = (l: Laid): boolean => l.at !== this.leg || Math.abs(l.block.mark - x) > 260;
      while (this.laid.length > 1 && this.laid[this.laid.length - 1]!.at > this.leg - 0.1 && far(this.laid[this.laid.length - 1]!) && this.unseen(this.laid[this.laid.length - 1]!.block, 1, run(1))) this.take(1);
      while (this.laid.length > 1 && this.laid[0]!.at < this.leg + 0.1 && far(this.laid[0]!) && this.unseen(this.laid[0]!.block, -1, run(-1))) this.take(-1);
    }
    for (const side of [1, -1] as const) {
      for (let i = 0; i < 12; i++) {
        const next = this.coming(side);
        if (!next) break;
        // Something on this stretch may be seen from farther away than the rest: then more line is laid, or it could not come unseen when it is its turn.
        const { at } = this.laid[side > 0 ? this.laid.length - 1 : 0]!;
        const more = next.at === at ? Math.max(...(this.legs[at]?.specs ?? this.between(at)).map((s) => sight(s, side))) : view;
        // What was taken up behind us comes back only where one would miss it: sooner, it would be taken up again at once.
        const reach = stretch && (this.leg - next.at) * side < 0 ? sight(next.specs[0]!, side) + UNSEEN + run(side) : Math.max(more, sight(next.specs[0]!, side)) + AHEAD;
        if (side > 0 ? this.world.right >= x + reach : this.world.left <= x - reach) break;
        this.lay(side, next);
      }
    }
    this.anew = false;
  }

  move(seconds: number): void {
    const { x } = this.train;
    this.steer();
    const stop = this.tunnel ? undefined : this.mark(this.leg);
    if (stop !== undefined) this.rush ||= Math.min(RUSH, Math.max(1, Math.abs(stop - x) / LONG));
    this.train.move(seconds, this.goal());
    if (this.tunnel) this.pass(this.train.x - x);
    else if (this.legs[this.leg]!.stop !== undefined && this.mark(this.leg) === undefined) this.summon();
    this.extend();
  }

  /** What a train that runs this way goes through before it is where it goes to. */
  private before(way: 1 | -1): Spec[] {
    const between = this.between(this.leg - way * 0.5);
    return between.length ? between : this.legs[this.leg - way]?.specs ?? [];
  }

  /** Whether the line would end in the window of a train so many metres before its stop. */
  private short(off: number): boolean {
    const { stop, specs } = this.legs[this.leg]!;
    if (stop === undefined) return false;
    const reach = this.way > 0 ? specs[0]!.left + stop : specs[0]!.right - stop;
    return off + World.view(this.half) > reach && !this.before(this.way).some((s) => s.ready());
  }

  private pass(way: number): void {
    const t = this.tunnel!;
    const { edge } = this;
    t.from -= way;
    t.to -= way;
    t.run += way;
    if (this.dark && !t.through) {
      this.gone += Math.abs(way);
      const { v } = this.train;
      const back = this.way > 0 ? -1 : 1;
      // Beyond the first place and the last there is nothing to come from. The train turns round in the dark.
      if (this.legs[this.leg]!.stop !== undefined && !this.before(this.way).length && this.before(back).length) { this.way = back; t.from = -1e6; t.to = 1e6; }
      // Far enough from the stop to brake, and to leave the mouth of the tunnel behind.
      const off = Math.max(halting(Math.abs(v)) + 2.5, 2 * edge + WING + 0.5);
      const here = this.legs[this.leg]!.specs[0]!.ready();
      this.alone = here && this.short(off + Math.abs(v) * LAG) ? (this.alone ?? 0) + Math.abs(way) : null;
      if (this.gone < DARK || !here || v * this.way < CREEP - 0.5 || (this.alone !== null && this.alone < PATIENCE)) return;
      // In the dark: another part of the line, and the train already braking toward it.
      t.through = true;
      this.found(this.leg);
      const stop = this.mark(this.leg);
      this.train.put(stop === undefined ? 0 : stop - this.way * off, v);
      if (this.way > 0) { t.from = -1e6; t.to = edge + 0.2; } else { t.from = -edge - 0.2; t.to = 1e6; }
      this.onDark();
    } else if (t.through && (t.to < -edge - WING || t.from > edge + WING)) {
      this.tunnel = null;
      if (this.next !== null) this.go(this.next, this.haste);
    }
  }

  /** Without motion: simply there. `anew`: a phone was turned on its side, so the train stands elsewhere in the same place. */
  jump(leg: number, anew = false): void {
    this.leg = leg;
    this.next = null;
    this.tunnel = null;
    this.turn = false;
    this.way = 1;
    if (anew || this.mark(leg) === undefined) this.found(leg);
    this.train.put(this.mark(leg) ?? 0);
    this.anew = true;
    this.extend();
  }
}
