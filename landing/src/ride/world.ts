/**
 * The line: blocks of country one after another, each laid once, out of sight, and never moved again.
 * What lies behind us stays where it was, so the way back shows the same country.
 */
import { Scene, type Vector3 } from 'three';
import { type Air, mixAir } from './air.ts';
import { ramp } from './cue.ts';
import type { Frame, Thing } from './piece.ts';

export interface Lamp {
  /** x from the block's mark, height, -distance. */
  at: [number, number, number];
  power: number;
  colour: [number, number, number];
  /** Way and edge of its beam; edge -1 shines all round. */
  cone: [number, number, number, number];
}

/** A river under the line: where its middle runs right below the window, metres from the mark; how far it goes to the right with every metre away from us; and where the land ends, metres from its middle. */
export interface River { x: number; lean: number; left: number; right: number }

export interface Spec {
  name: string;
  /** Metres it reaches to the left and to the right of its mark. */
  left: number;
  right: number;
  /** The hour here. */
  air: Air;
  /** Metres before the mark at which this hour has fully come. */
  early?: number;
  lamps?: Lamp[];
  /** Where it does not snow: from, to, and how far from us the roof begins, metres. */
  roof?: [number, number, number];
  /** What it is part of: rows far back go on as long as their country does. */
  country?: string;
  river?: River;
  /** Open land: our lamp lights it far out. Whether there is more of it past its left end and past its right one. */
  open?: [boolean, boolean];
  /** Share of the light from outside that still comes in while the carriage is x metres from the mark: something stands close to the line. */
  shade?(x: number): number;
  /** What stands so far back that one sees it before the block itself, and longer: the outermost of it on both sides, metres from the mark and from the window. */
  far?: Record<'left' | 'right', [x: number, d: number][]>;
  /** Whether its pictures are here. */
  ready(): boolean;
  build(): Thing[];
}

export class Block {
  readonly spec: Spec;
  readonly mark: number;
  things: Thing[] | null = null;
  constructor(spec: Spec, mark: number) { this.spec = spec; this.mark = mark; }
  get from(): number { return this.mark - this.spec.left; }
  get to(): number { return this.mark + this.spec.right; }
}

/** Metres beyond the window at which a block is built and at which it is taken down again. */
const REACH = 30;
const KEEP = 90;
/** Metres of the way on which things far back come out of the haze. */
const HAZE = 12;
/** Metres before the end of open land at which our lamp's light on it is gone, and at which it is whole: before the last block of it is taken up behind us. */
const OPEN = [12, 26] as const;

export class World {
  readonly scene = new Scene();
  readonly blocks: Block[] = [];
  /** Things that go with us: sky, snow, sheets of mist. */
  private readonly own: Thing[] = [];
  private stale = true;
  /** Gets everything that is put up, long before it can be seen. */
  built: (things: readonly Thing[]) => void = () => {};
  /** What can stand so close that nothing else is seen: the wall of the tunnel. */
  veil: Thing | null = null;
  /** How far the ground is looked at, metres from the window: what lies farther belongs to nobody. */
  static readonly DEPTH = 36;

  add(...things: Thing[]): void { this.own.push(...things); this.stale = true; this.built(things); }

  /** Clears the line. Only in the dark. */
  clear(): void {
    for (const b of this.blocks) this.drop(b);
    this.blocks.length = 0;
    this.stale = true;
  }

  get left(): number { return this.blocks[0]?.from ?? 0; }
  get right(): number { return this.blocks[this.blocks.length - 1]?.to ?? 0; }

  /** Puts a block at one end of the line and says where its mark is. */
  lay(spec: Spec, side: 1 | -1 = 1): Block {
    const mark = this.blocks.length === 0 ? 0 : side > 0 ? this.right + spec.left : this.left - spec.right;
    const block = new Block(spec, mark);
    if (side > 0) this.blocks.push(block); else this.blocks.unshift(block);
    return block;
  }

  /** Metres of line the window looks at to each side. */
  static view(half: number): number { return half * World.DEPTH + 2; }

  /** Metres before a block's left end, and behind its right one, at which something of it comes into the window. */
  static sight({ far, left, right }: Spec, half: number): [number, number] {
    const view = World.view(half);
    return [Math.max(view, ...(far?.left ?? []).map(([x, d]) => half * d - x - left + 2)), Math.max(view, ...(far?.right ?? []).map(([x, d]) => half * d + x - right + 2))];
  }

  /** Takes a block up again: one that nobody sees, at an end of the line. */
  cut(block: Block): void {
    const i = this.blocks.indexOf(block);
    if (i !== 0 && i !== this.blocks.length - 1) throw new Error('only the ends of the line can go');
    this.drop(block);
    this.blocks.splice(i, 1);
  }

  update(f: Frame): void {
    /** Metres until something of this block may be seen. */
    const off = (b: Block): number => { const [left, right] = World.sight(b.spec, f.half); return Math.max(b.from - f.at - left, f.at - b.to - right); };
    for (const b of this.blocks) {
      const away = off(b);
      if (away < REACH && !b.things) { b.things = b.spec.build(); this.stale = true; this.built(b.things); }
      else if (away > KEEP && b.things) this.drop(b);
    }
    if (this.stale) this.sort();
    for (const t of this.own) t.mesh.visible = t.update(f, f.at);
    for (const b of this.blocks) {
      // What stands farther back than the ground is looked at sinks into the haze before its block may be taken up, unless the block stays until that is out of the window as well.
      const near = b.spec.far ? 1 : Math.min(1, Math.max(0, -off(b) / HAZE));
      for (const t of b.things ?? []) t.mesh.visible = t.update(f, b.mark, near * near * (3 - 2 * near));
    }
    // The wall fills the window: the country behind it is not drawn.
    if (f.dark && this.veil?.mesh.visible) for (const mesh of this.scene.children) mesh.visible = mesh === this.veil.mesh;
  }

  private drop(b: Block): void {
    if (!b.things) return;
    for (const t of b.things) t.dispose();
    b.things = null;
    this.stale = true;
  }

  private sort(): void {
    this.stale = false;
    const all = [...this.own, ...this.blocks.flatMap((b) => b.things ?? [])];
    all.sort((a, b) => b.key - a.key);
    this.scene.clear();
    for (const t of all) this.scene.add(t.mesh);
  }

  /** From where to where the line runs through this country, the stretch nearest to us. */
  reach(country: string, at: number): [number, number] | null {
    let best: [number, number] | null = null;
    let off = Infinity;
    for (let i = 0; i < this.blocks.length; i++) {
      if (this.blocks[i]!.spec.country !== country) continue;
      const { from } = this.blocks[i]!;
      while (this.blocks[i + 1]?.spec.country === country) i++;
      const { to } = this.blocks[i]!;
      const away = Math.max(from - at, at - to, 0);
      // The first and the last block of the line are not where the country ends.
      if (away < off) { off = away; best = [this.blocks[0]!.from === from ? -1e6 : from, i === this.blocks.length - 1 ? 1e6 : to]; }
    }
    return best;
  }

  /**
   * How much of our lamp's light goes out over the land where we are, 0 to 1. It is drawn in before open land ends:
   * light that stopped at a line on the ground would show where one block ends and the next begins.
   */
  open(at: number): number {
    const { blocks } = this;
    let room = -Infinity;
    for (let i = 0; i < blocks.length; i++) {
      const first = blocks[i]!;
      if (!first.spec.open) continue;
      while (blocks[i + 1]?.spec.open) i++;
      const last = blocks[i]!;
      // Where the line is not laid yet, a block knows itself what follows.
      const from = first === blocks[0] && first.spec.open[0] ? -Infinity : first.from;
      const to = i === blocks.length - 1 && last.spec.open![1] ? Infinity : last.to;
      room = Math.max(room, Math.min(at - from, to - at));
    }
    return ramp(OPEN[0], OPEN[1], room);
  }

  /** The hour where we are: it goes from one block's to the next while we travel from mark to mark. */
  air(at: number): Air {
    const { blocks } = this;
    if (blocks.length === 0) throw new Error('no line');
    let i = 0;
    while (i < blocks.length && blocks[i]!.mark < at) i++;
    const a = blocks[Math.max(0, i - 1)]!;
    const b = blocks[Math.min(blocks.length - 1, i)]!;
    if (a === b) return a.spec.air;
    const t = Math.min(1, (at - a.mark) / Math.max(1, b.mark - (b.spec.early ?? 0) - a.mark));
    return mixAir(a.spec.air, b.spec.air, t * t * (3 - 2 * t));
  }

  /** The roof nearest to us, metres from the carriage. */
  roof(at: number): [number, number, number] {
    let best: [number, number, number] = [1, -1, 0];
    let off = Infinity;
    for (const { spec, mark } of this.blocks) {
      if (!spec.roof) continue;
      const [from, to, front] = [spec.roof[0] + mark - at, spec.roof[1] + mark - at, spec.roof[2]];
      const away = Math.max(from, -to, 0);
      if (away < off) { off = away; best = [from, to, front]; }
    }
    return best;
  }

  /** The river nearest to us, its x in metres from the carriage. */
  river(at: number): River | null {
    let best: River | null = null;
    for (const { spec, mark } of this.blocks) {
      if (!spec.river) continue;
      const x = mark + spec.river.x - at;
      if (!best || Math.abs(x) < Math.abs(best.x)) best = { ...spec.river, x };
    }
    return best;
  }

  /** Share of the light from outside that comes in here. */
  shade(at: number): number { return this.blocks.reduce((share, { spec, mark, from, to }) => (spec.shade && at > from - 5 && at < to + 5 ? share * spec.shade(at - mark) : share), 1); }

  /** The lamps that light the snow here: the nearest first. */
  lamps(at: number, count: number, put: (i: number, lamp: Lamp | null, x: number) => void): void {
    const near: { lamp: Lamp; x: number; off: number }[] = [];
    for (const b of this.blocks) {
      if (!b.spec.lamps || Math.abs(b.mark - at) > 80) continue;
      for (const lamp of b.spec.lamps) {
        const x = b.mark + lamp.at[0] - at;
        near.push({ lamp, x, off: Math.abs(x) - lamp.power });
      }
    }
    near.sort((a, b) => a.off - b.off);
    for (let i = 0; i < count; i++) put(i, near[i]?.lamp ?? null, near[i]?.x ?? 0);
  }
}

export type { Vector3 };
