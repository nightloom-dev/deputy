/**
 * The deputy at a stop. What his hands do is a row of pictures, and his head has pictures of its own: he looks at what he
 * holds, then up at us, and after us when the train leaves. He breathes and shifts his weight the whole time.
 */
import { Matrix4, Vector3 } from 'three';
import { clamp, smooth } from './cue.ts';
import type { Kit, Part } from './load.ts';
import { type Frame, Piece, type PieceOptions, type Thing, lifted } from './piece.ts';
import { type Stage, turn } from './stage.ts';

export interface Doing {
  /** How far the thing he does here with his hands has come, 0 to 1. */
  hands: number;
  /** Where he looks: 0 at what he has in hand, 1 at us. */
  eyes: number;
}

/** Metres he leans aside at a height of one metre; it grows with the square of the height. */
const LEAN = 0.004;
const PHASE = 1.7;
/** Seconds he takes to look up or down, and how fast his eyes follow a train, metres a second. */
const NOD = 0.55;
const FOLLOW = 3.2;

const name = (what: string, i: number): string => `${what}${String(i).padStart(2, '0')}`;
const lean = (f: Frame, up: number): number => { const t = f.calm ? 0 : f.time + PHASE; return LEAN * up * up * (Math.sin(t * 0.9) + 0.35 * Math.sin(t * 2.3 + 1)); };

/** Pictures of his head by where the one stands whom he looks at: metres right of the mark, and the number of the picture. Left to right. */
export type Heads = readonly (readonly [metres: number, picture: number])[];

export class Eyes {
  private up = 1;
  private at = NaN;
  private time = NaN;
  private readonly down: number;
  private readonly heads: Heads;
  private readonly doing: Doing;

  /** `down`: so many pictures, from 0 on, lead from what he holds up to us. */
  constructor(down: number, heads: Heads, doing: Doing) { this.down = down; this.heads = heads; this.doing = doing; }

  pick(f: Frame, off: number): [number, number, number] {
    const { heads, down } = this;
    const near = heads.reduce((a, b) => (Math.abs(b[0] - off) < Math.abs(a[0] - off) ? b : a));
    const seconds = f.time - this.time;
    this.time = f.time;
    if (f.calm || !(seconds >= 0 && seconds < 0.5)) { this.up = Math.round(this.doing.eyes); this.at = near[0]; }
    else {
      const go = (from: number, to: number, most: number): number => from + Math.max(-most, Math.min(most, to - from));
      const { eyes } = this.doing;
      // Before he looks down he looks straight at us, and when he has looked up again.
      if (this.up < 1 || (eyes < 1 && Math.abs(near[0] - this.at) < 1e-3)) { this.at = near[0]; this.up = go(this.up, eyes, seconds / NOD); }
      // A standing train is looked at with one picture: two of them would blur his face.
      else this.at = go(this.at, eyes < 1 || Math.abs(f.speed) < 0.05 ? near[0] : off, (FOLLOW + Math.abs(f.speed)) * seconds);
    }
    if (this.up < 1) {
      const p = smooth(this.up) * down;
      const i = Math.min(down - 1, Math.floor(p));
      return [i, i + 1 === down ? near[1] : i + 1, p - i];
    }
    const right = heads.findIndex(([m]) => m >= this.at);
    if (right <= 0) { const end = heads[right < 0 ? heads.length - 1 : 0]![1]; return [end, end, 0]; }
    const [a, b] = [heads[right - 1]!, heads[right]!];
    // Straight at one of them the other is not needed, and may not be here yet.
    return this.at === b[0] ? [b[1], b[1], 0] : [a[1], b[1], (this.at - a[0]) / (b[0] - a[0])];
  }
}

export interface Stand {
  /** Painter's order of himself. */
  key: number;
  /** Where the train stands, metres right of the mark. */
  stop: number;
  /** Where he stands, metres from where he stood for his pictures. */
  x?: number;
  /** Height of the ground under his boots in those pictures, and how much higher it is where he stands. */
  foot: number;
  legs?: number;
  doing: Doing;
  down: number;
  heads: Heads;
  light?: PieceOptions['light'];
  spill?: number;
  /** Painter's order of his hand while it reaches over something, and the number of the first picture in which it does. */
  over?: [key: number, first: number];
}

const list = (kit: Kit, what: string, from: number): Part[] => { const parts: Part[] = []; for (let i = from; kit.parts.has(name(what, i)); i++) parts.push(kit.part(name(what, i))); return parts; };

/** Himself: the picture from the stop with all it does, and the ones for passing by. */
export function deputy(stage: Stage, kit: Kit, o: Stand): Thing[] {
  const { doing } = o;
  const joints = kit.things.joints;
  const same: Omit<PieceOptions, 'key'> = { x: o.x ?? 0, foot: o.foot, sway: LEAN, phase: PHASE, breath: true, ...(o.legs && { legs: o.legs }), ...(o.light && { light: o.light }), ...(o.spill !== undefined && { spill: o.spill }) };
  const bodies = [kit.part('deputy'), ...list(kit, 'do', 1)];
  const last = bodies.length - 1;
  const step = (): number => clamp(doing.hands) * last;
  const pair = (p: number, end: number): [number, number, number] => { const i = Math.min(end, Math.max(0, Math.floor(p))); return i >= end ? [end, end, 0] : [i, i + 1, Math.max(0, p - i)]; };
  const things: Piece[] = [];
  const add = (part: string, own: Pick<PieceOptions, 'key' | 'role' | 'flip'>): Piece => {
    const piece = new Piece(kit, kit.part(part), stage.uniforms, { ...same, ...own });
    piece.stop = o.stop;
    things.push(piece);
    return piece;
  };
  add('deputy', { key: o.key + 0.01, role: 'shot', ...(last > 0 && { flip: { parts: bodies, pick: () => pair(step(), last), ...(joints && { joints }) } }) });
  const eyes = new Eyes(o.down, o.heads, doing);
  add('head00', { key: o.key - 0.01, role: 'shot', flip: { parts: list(kit, 'head', 0), pick: (f, off) => eyes.pick(f, off) } });
  const shown: ((t: Piece) => void)[] = things.map(() => () => {});
  if (o.over) {
    const [key, first] = o.over;
    const hands = list(kit, 'hand', first);
    add(name('hand', first), { key, role: 'shot', flip: { parts: hands, pick: () => pair(step() - first, hands.length - 1), ...(joints && { joints: joints.slice(first, first + hands.length) }) } });
    shown.push((t) => { const p = step() - first; t.shown = clamp(p + 1) * clamp(hands.length - p); });
  }
  add('p_deputy', { key: o.key + 0.02, role: 'strip' });
  // In passing he is seen before the thing was done, or after it.
  const other = kit.parts.has('p_deputyC');
  shown.push((t) => { t.shown = other && doing.hands > 0.5 ? 0 : 1; });
  if (other) { add('p_deputyC', { key: o.key + 0.02, role: 'strip' }); shown.push((t) => { t.shown = doing.hands > 0.5 ? 1 : 0; }); }
  return things.map((piece, i): Thing => ({ key: piece.key, mesh: piece.mesh, update: (f, mark, near) => { shown[i]!(piece); return piece.update(f, mark, near); }, dispose: () => piece.dispose() }));
}

/** The lantern on its ring: it lags behind the hand that carries it, swings out, and stirs a little on its own. */
export class Lantern {
  /** For its picture. */
  readonly move = new Matrix4();
  /** How far it has come from where its picture was taken, its flame included. */
  readonly way = new Vector3();
  angle = 0;
  private readonly ring: Vector3;
  private readonly rings: readonly Vector3[];
  private readonly slide = new Matrix4();
  private readonly at = new Vector3();
  private speed = 0;
  private x = NaN;
  private pace = 0;
  private time = NaN;

  /** `ring`: where it hung for its picture. `rings`: where his hand has it in each picture of what he does. */
  constructor(ring: Vector3, rings: readonly (readonly number[])[] = []) {
    this.ring = ring;
    this.rings = rings.map(([x, y, d]) => new Vector3(x, y, -d!));
  }

  /** `hand`: which of those pictures is due, or nothing when it hangs where its picture has it. `foot`: height of the ground he stands on. `stir`: how it swings on its own. `hold`: how much of his own swaying it goes along with. */
  step(f: Frame, hand: number | null, foot: number, stir: (time: number) => number, hold = 1): void {
    const { rings, ring, at } = this;
    if (hand !== null && rings.length) { const i = Math.min(rings.length - 2, Math.floor(hand)); at.lerpVectors(rings[i]!, rings[i + 1]!, hand - i); } else at.copy(ring);
    const seconds = Math.min(0.1, f.time - this.time);
    this.time = f.time;
    if (f.calm || !(seconds > 0) || Number.isNaN(this.x)) { this.pace = this.speed = 0; if (f.calm) this.angle = 0; }
    else {
      const pace = (at.x - this.x) / seconds;
      const push = Math.max(-9, Math.min(9, (pace - this.pace) / seconds));
      this.pace = pace;
      for (let left = seconds; left > 1e-6; left -= 1 / 120) {
        const t = Math.min(left, 1 / 120);
        this.speed += t * (push / 0.24 - 39 * this.angle - 1.7 * this.speed);
        this.angle += t * this.speed;
      }
    }
    this.x = at.x;
    if (hand !== null) { at.x += lean(f, at.y - foot) * clamp(hold); at.y += lifted(f) * clamp(hold); }
    const a = Math.max(-0.5, Math.min(0.5, this.angle)) + (f.calm ? 0 : stir(f.time));
    turn(this.move, ring, a);
    this.way.subVectors(at, ring);
    this.move.premultiply(this.slide.makeTranslation(this.way.x, this.way.y, this.way.z));
    this.way.x += 0.21 * a;
  }
}
