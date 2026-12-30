/** Everything that stands along the line. Each thing keeps its own place in metres; only the carriage moves. */
import { type BufferGeometry, Matrix4, Mesh, type RawShaderMaterial, type Texture, Vector2, Vector3, Vector4 } from 'three';
import type { RGB } from './air.ts';
import { ramp } from './cue.ts';
import { QUAD, type U, blended } from './gl.ts';
import * as glsl from './glsl.ts';
import { SHOT } from './lens.ts';
import type { Kit, Light, Part } from './load.ts';
import { World } from './world.ts';

/** One moment, as every thing outside needs to know it. */
export interface Frame {
  /** Where the carriage is, metres along the line, and how fast it goes. */
  at: number;
  speed: number;
  time: number;
  calm: boolean;
  /** Half of what the window shows, as a tangent, with a margin for the head. */
  half: number;
  /** Strength of each light on the country now. */
  light: Record<Light, RGB>;
  /** How far the light of our lamp on the wall goes out over the land here, 0 to 1. */
  open: number;
  /** Nobody has seen this country yet: the wall of the tunnel fills the window, or it is the first picture. */
  dark: boolean;
}

/** Seconds in which something far back comes up out of the haze. */
const RISE = 2.5;

/**
 * For what goes along with us in a country: how far it has come up out of the haze, 0 to 1. Whatever the train brings into the window is there as a whole;
 * where the country or its pictures come late, while the window looks at that place already, it comes up slowly.
 * `reach`: from where to where it goes, metres along the line; `far`: metres from the window.
 */
export function rising(kit: Kit, reach: (at: number) => [number, number] | null, far: number): (f: Frame) => number {
  let up = 0;
  let last = NaN;
  let version = -1;
  let here = false;
  return (f) => {
    const seconds = Math.max(0, f.time - last || 0);
    last = f.time;
    if (version !== kit.version) { version = kit.version; here = kit.has(['go']); }
    const r = reach(f.at);
    if (!r || !here) return (up = 0);
    const seen = r[1] - f.at > -f.half * far && r[0] - f.at < f.half * far;
    return (up = !seen || f.calm || f.dark ? 1 : Math.min(1, up + seconds / RISE));
  };
}

export interface Thing {
  /** Painter's order: how far away it counts as being. Farther things are drawn first. */
  readonly key: number;
  readonly mesh: Mesh;
  /** `mark`: where the block it belongs to stands; `near`: 0 once that block is out of reach, 1 where it is around us. Returns whether it is in the window at all. */
  update(frame: Frame, mark: number, near?: number): boolean;
  dispose(): void;
}

/** How long the eye's shutter stays open, seconds. */
const SHUTTER = 1 / 110;

/** Pictures of one thing taken one after the other, all in the same frame. */
export interface Flip {
  parts: readonly Part[];
  /** Which two of them are due and how far it is from the one to the other, 0 to 1. `off`: metres the carriage is right of the mark. */
  pick(f: Frame, off: number): readonly [from: number, to: number, share: number];
  /** Shoulder, elbow and hand of both arms in each picture, pixels of the view from the stop: between two pictures the arms go on. */
  joints?: readonly (readonly number[])[];
}

/** Upper arm and forearm, right and left: from which joint to which. */
const BONES = [[0, 1], [1, 2], [3, 4], [4, 5]] as const;
/** How far a full chest lifts the shoulders, metres, and breaths a second. */
const CHEST = 0.007;
export const BREATHS = 0.27;

export interface PieceOptions {
  key: number;
  /** Metres from the block's mark. */
  x?: number;
  y?: number;
  z?: number;
  scale?: number;
  /** Seen only near the stop, only away from it, or always. */
  role?: 'shot' | 'strip' | 'both';
  flip?: Flip;
  /** Whether it breathes. */
  breath?: boolean;
  /** How much higher the ground is here than where the picture was taken: his legs make up for it, his hands stay where they are. */
  legs?: number;
  /** How far its top sways, and its own moment of doing so. */
  sway?: number;
  phase?: number;
  foot?: number;
  move?: Matrix4;
  /** The picture was taken by a camera whose columns look aside: so many metres to the right with every metre away. */
  lean?: number;
  /** It lies under the moon and shines: of the light `moon` only what comes back right at us is seen. */
  path?: boolean;
  words?: { map: Texture; face: [number, number, number, number] };
  glint?: boolean;
  /** Share of the width over which its ends fade, and from what distance on. */
  edges?: [number, number];
  /** Where along the track it may be seen: from, to, softness of both ends, metres from the carriage. */
  keep?: Vector4;
  /** And where not, measured the same way. */
  gap?: Vector4;
  /** Metres over its lowest point in which it goes under in the mist on the ground. */
  sink?: number;
  /** How much of our windows' light reaches it even where no pane throws it: a glow off the walls of the compartment. */
  spill?: number;
  /** How much of the light of our lamp on the wall goes out over the land onto it: farther than that of the ceiling. */
  wash?: number;
  /** Strength of single lights on this piece, where they are not the hour's. */
  light?: Partial<Record<Light, RGB | ((f: Frame) => RGB)>>;
}

/** Metres from the stop where the picture taken there takes over from the strips. */
export const NEAR = { in: [3.6, 2.7], out: [2.5, 1.6] } as const;
const WHITE: RGB = [1, 1, 1];
const lowest = ({ geometry }: Part): number => { const at = geometry.getAttribute('position'); let y = Infinity; for (let i = 0; i < at.count; i++) y = Math.min(y, at.getY(i)); return y; };

export class Piece implements Thing {
  readonly key: number;
  readonly mesh: Mesh;
  readonly part: Part;
  /** 0 hides it. */
  shown = 1;
  readonly kit: Kit;
  private readonly material: RawShaderMaterial;
  private readonly o: PieceOptions;
  private readonly gains: Vector3[];
  private readonly put: Vector4;
  private readonly from: number;
  private readonly to: number;
  private readonly far: number;
  /** Whether all of it stands farther back than its block is looked at. */
  private readonly back: boolean;
  private seen = -1;

  constructor(kit: Kit, part: Part, shared: U, options: PieceOptions) {
    this.kit = kit;
    this.part = part;
    this.o = options;
    this.key = options.key;
    const k = options.scale ?? 1;
    const defines: Record<string, string> = { LIGHTS: String(part.lights.length) };
    // Numbers never go into a program's text: each new text is one more program to make.
    part.lights.forEach((l, i) => { if (i) defines[`LIT${i}`] = l.light === 'train' ? `* (mix(uSpill.x, 1.0, panes(vP))${options.wash ? ' + uSpill.y * uOpen * wash(vP)' : ''})` : l.light === 'moon' ? '* path(vP)' : ''; });
    const move = options.move ?? (options.lean ? new Matrix4().set(1, 0, -options.lean, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1) : undefined);
    if (move) defines.MOVE = '';
    if (options.path) defines.PATH = '';
    if (options.words) defines.WORDS = '';
    if (options.glint) defines.GLINT = '';
    // Sunlit snow glitters by itself.
    const sun = part.lights.findIndex((l) => l.light === 'sun');
    if (options.glint && sun >= 0) defines.SPARK = String(sun);
    if (options.edges) defines.EDGES = '';
    if (options.keep) defines.KEEP = '';
    if (options.gap) defines.GAP = '';
    if (options.sink) defines.SINK = '';
    if (options.legs) defines.LEGS = '';
    if (options.flip) defines.FLIP = '';
    if (options.flip?.joints) defines.BONES = String(BONES.length);
    this.gains = part.lights.map(() => new Vector3());
    this.put = new Vector4(0, options.y ?? 0, options.z ?? 0, k);
    this.material = blended(glsl.pieceVertex, glsl.pieceFragment, {
      uViewProj: shared.uViewProj!, uEye: shared.uEye!, uFog: shared.uFog!, uFogMoon: shared.uFogMoon!, uFogDensity: shared.uFogDensity!, uMoonDir: shared.uMoonDir!, uTime: shared.uTime!, uOdo: shared.uOdo!, uOpen: shared.uOpen!,
      uPut: { value: this.put }, uSway: { value: new Vector4(options.foot ?? 0.6, options.sway ?? 0, 0, 0) },
      tSheet: { value: null }, uAt: { value: part.lights.map((l) => new Vector4(...l.at)) }, uGain: { value: this.gains },
      uShow: { value: 1 }, uSmear: { value: 0 }, uGlint: { value: 3.2 }, uSpill: { value: new Vector2(options.spill ?? 0, options.wash ?? 0) },
      ...(move && { uMove: { value: move } }),
      ...(options.words && { tWords: { value: options.words.map }, uFace: { value: new Vector4(...options.words.face) } }),
      ...(options.edges && { uEdges: { value: new Vector4(options.edges[0], 1 - options.edges[0], options.edges[1], 0) } }),
      ...(options.keep && { uKeep: { value: options.keep } }),
      ...(options.gap && { uGap: { value: options.gap } }),
      ...(options.legs && { uLegs: { value: options.legs } }),
      ...(options.sink && { uSink: { value: new Vector2(lowest(part), lowest(part) + options.sink) } }),
      ...(options.flip && { tNext: { value: null }, uNext: { value: part.lights.map((l) => new Vector4(...l.at)) }, uThen: { value: part.lights.map(() => new Vector3()) }, uMix: { value: 0 } }),
      ...(options.flip?.joints && {
        uFrame: { value: new Vector4(part.rect[0], part.rect[1], part.rect[2] - part.rect[0], part.rect[3] - part.rect[1]) },
        uNow: { value: BONES.map(() => new Vector4()) }, uWas: { value: BONES.map(() => new Vector4()) }, uWill: { value: BONES.map(() => new Vector4()) },
      }),
    }, defines);
    this.mesh = still(new Mesh(part.geometry, this.material));
    // What it covers once it stands where it stands.
    const aside = (options.lean ?? 0) * part.far;
    this.from = (part.from + Math.min(0, aside)) * k;
    this.to = (part.to + Math.max(0, aside)) * k;
    this.far = part.far * k - (options.z ?? 0);
    this.back = part.near * k - (options.z ?? 0) > World.DEPTH;
  }

  update(f: Frame, mark: number, near = 1): boolean {
    const x = mark + (this.o.x ?? 0) - f.at;
    const u = this.material.uniforms;
    let show = this.back ? this.shown * near : this.shown;
    // Seen from the stop there is one picture, seen in passing another. The new one is whole before the old one goes.
    const off = Math.abs(f.at - this.stop - mark);
    if (this.o.role === 'shot') show *= ramp(NEAR.in[0], NEAR.in[1], off);
    else if (this.o.role === 'strip') show *= ramp(NEAR.out[1], NEAR.out[0], off);
    const reach = f.half * this.far;
    if (show < 0.004 || x + this.to < -reach || x + this.from > reach) return false;
    const [part, next] = this.o.flip ? this.leaf(this.o.flip, f, f.at - mark) : [this.part, null];
    if (this.seen !== this.kit.version && !next) {
      this.seen = this.kit.version;
      u.tSheet!.value = this.kit.picture(this.part);
    }
    if (!u.tSheet!.value) return false;
    this.put.x = x;
    u.uShow!.value = show;
    const way = Math.abs(f.speed) * SHUTTER;
    u.uSmear!.value = way < 0.002 ? 0 : this.part.kind === 'strip' ? way / this.part.width : (way * SHOT.f) / this.part.near / this.part.width;
    if (this.o.sway) (u.uSway!.value as Vector4).z = f.calm ? 0 : f.time + (this.o.phase ?? 0);
    if (this.o.breath) (u.uSway!.value as Vector4).w = lifted(f);
    part.lights.forEach((l, i) => {
      const own = this.o.light?.[l.light];
      const g = typeof own === 'function' ? own(f) : own ?? f.light[l.light] ?? WHITE;
      this.gains[i]!.set(g[0] * l.top, g[1] * l.top, g[2] * l.top);
      if (next) { const { top } = next.lights[i]!; (u.uThen!.value as Vector3[])[i]!.set(g[0] * top, g[1] * top, g[2] * top); }
    });
    return true;
  }

  /** Opens the two pictures that are due. For one that is not here yet the nearest that is: he stands still for a moment rather than being gone. */
  private leaf({ parts, pick, joints }: Flip, f: Frame, off: number): [Part, Part] {
    const [first, then, share] = pick(f, off);
    const here = (i: number): number => { for (let k = 0; k < parts.length; k++) for (const j of [i - k, i + k]) if (parts[j] && this.kit.picture(parts[j])) return j; return i; };
    const [from, to] = [here(first), here(then)];
    const [a, b] = [parts[from]!, parts[to]!];
    const u = this.material.uniforms;
    u.tSheet!.value = this.kit.picture(a);
    u.tNext!.value = this.kit.picture(b);
    u.uMix!.value = from === to || !u.tNext!.value ? 0 : share;
    a.lights.forEach((l, i) => { (u.uAt!.value as Vector4[])[i]!.set(...l.at); (u.uNext!.value as Vector4[])[i]!.set(...b.lights[i]!.at); });
    if (joints) {
      BONES.forEach(([p, q], i) => {
        const at = (k: number, out: Vector4): Vector4 => { const j = joints[k]!; return out.set(j[2 * p]!, j[2 * p + 1]!, j[2 * q]!, j[2 * q + 1]!); };
        const was = at(from, (u.uWas!.value as Vector4[])[i]!);
        const will = at(to, (u.uWill!.value as Vector4[])[i]!);
        (u.uNow!.value as Vector4[])[i]!.lerpVectors(was, will, share);
      });
    }
    return [a, b];
  }

  /** Metres from the mark to where the train stands at this place. */
  stop = 0;

  dispose(): void { this.material.dispose(); }
}

/** A row of trees, roofs or hills that repeats. It is laid tile by tile where we are, and seen only along its own country. */
export class Belt implements Thing {
  readonly key: number;
  readonly mesh: Mesh;
  protected readonly piece: Piece;
  private readonly wide: number;
  private readonly side: 0 | 1;
  private readonly keep: Vector4;
  private readonly reach: (at: number) => [number, number] | null;
  private readonly hole = new Vector4(1e6, 2e6, 1, 0);
  private readonly open: ((at: number) => [number, number] | null) | undefined;
  private readonly up: (f: Frame) => number;

  /** Two of them, side 0 and 1, cover any window. `reach`: from where to where that country goes; `open`: from where to where nothing of the row stands. Metres along the line. */
  constructor(kit: Kit, part: Part, shared: U, options: PieceOptions & { wide: number; side: 0 | 1; soft: number; reach: (at: number) => [number, number] | null; open?: (at: number) => [number, number] | null }) {
    this.keep = new Vector4(0, 0, options.soft, 0);
    this.open = options.open;
    this.piece = new Piece(kit, part, shared, { ...options, keep: this.keep, ...(options.open && { gap: this.hole }) });
    this.key = options.key;
    this.mesh = this.piece.mesh;
    this.wide = options.wide;
    this.side = options.side;
    this.reach = options.reach;
    this.up = rising(kit, options.reach, part.far);
  }

  update(f: Frame): boolean {
    this.piece.shown = this.up(f);
    const reach = this.reach(f.at);
    if (!reach) return false;
    this.keep.x = reach[0] - f.at;
    this.keep.y = reach[1] - f.at;
    const hole = this.open?.(f.at);
    this.hole.x = hole ? hole[0] - f.at : 1e6;
    this.hole.y = hole ? hole[1] - f.at : 2e6;
    const half = f.half * this.piece.part.far;
    if (this.keep.y < -half || this.keep.x > half) return false;
    const here = Math.round(f.at / this.wide);
    const tile = this.side === 0 ? here : here + (f.at < here * this.wide ? -1 : 1);
    return this.piece.update(f, tile * this.wide);
  }

  dispose(): void { this.piece.dispose(); }
}

/** Something the page draws itself: a halo, mist, smoke. It hangs at x metres from its block's mark. */
export class Live implements Thing {
  readonly key: number;
  readonly mesh: Mesh;
  private readonly tell: (f: Frame, x: number, uniforms: U) => boolean | void;
  constructor(key: number, geometry: BufferGeometry, material: RawShaderMaterial, tell: (f: Frame, x: number, uniforms: U) => boolean | void) {
    this.key = key;
    this.mesh = still(new Mesh(geometry, material));
    this.tell = tell;
  }
  update(f: Frame, mark: number): boolean { return this.tell(f, mark - f.at, (this.mesh.material as RawShaderMaterial).uniforms) !== false; }
  dispose(): void {
    (this.mesh.material as RawShaderMaterial).dispose();
    if (this.mesh.geometry !== QUAD) this.mesh.geometry.dispose();
  }
}

/** Whether anything that stands on the line now comes out of this kit. */
export const uses = (world: { blocks: readonly { things: Thing[] | null }[] }, kit: Kit): boolean => world.blocks.some((b) => b.things?.some((t) => t instanceof Piece && t.kit === kit));

/** How far a breath lifts his shoulders now, metres. */
export const lifted = (f: Frame): number => (f.calm ? 0 : CHEST * (0.5 + 0.5 * Math.cos(2 * Math.PI * BREATHS * f.time)));

function still(mesh: Mesh): Mesh {
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  return mesh;
}
