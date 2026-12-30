/**
 * The open country: ploughed land with stacks of hay, a sledge that was left for the night and a hare; a frozen ditch with willows, a well and a plank over the ice; a lane with a gate, a snowman and a candle by it.
 * Behind them farms, a church, hills.
 * There are two sets of pictures of it, one for the night (`fields`) and one for the morning (`fields_dawn`); this file puts up either.
 */
import { BufferAttribute, BufferGeometry, DstColorFactor, OneFactor, Vector2, Vector3, Vector4, ZeroFactor } from 'three';
import { SMALL_JOBS } from '../../data/jobs.ts';
import { type Air, type RGB, NIGHT } from '../air.ts';
import { QUAD, blended } from '../gl.ts';
import { AIR, HEAD, NOISE } from '../glsl.ts';
import { halo } from '../live.ts';
import type { Kit } from '../load.ts';
import { Belt, type Frame, Live, Piece, type PieceOptions, type Thing, rising } from '../piece.ts';
import type { Stage } from '../stage.ts';
import * as words from '../words.ts';
import type { Lamp, River, Spec } from '../world.ts';
import { BACK, grow, moonlit, skylit } from './wood.ts';

/** A clear night: the moon stands low over the land and one sees far. */
export const FIELDS: Air = {
  ...NIGHT, moon: [0.28, 0.21], moonPower: 1.15, toward: [0.28, 0.21, -1], density: [0.0030, 9.0, 0.0036], fog: [0.0215, 0.0365, 0.0415],
  cold: 0.8, snow: 0, mist: 0.30, frost: 0.8,
};

/** What the lists in the kit count (THINGS in blender/fields.py), and the distance from the window at which each stood for its picture. */
const KINDS: [name: string, distance: number, sway: number][] = [
  ['willow0', 16, 1], ['willow1', 16, 1], ['stack0', 17, 0], ['stack1', 17, 0], ['shrub0', 15, 0.6], ['shrub1', 15, 0.6],
  ['well', 17.5, 0], ['snowman', 11.5, 0], ['hare', 13.2, 0], ['haul', 18.6, 0],
];
/** The faces of the two kinds of small plates: left end, foot, width and height, metres. */
const FACE: [number, number, number, number][] = [[-0.68, 1.49, 1.36, 0.46], [-1, 1.49, 2, 0.46]];
const TURN = 32;
/** How much of our lamp's light reaches the land; the eye that is used to the moon sees it more golden than it is, and less of it right below us. */
const WASH = 1.75;
/** Where open land ends it is what it is everywhere else. */
const ours = (k: number) => ({ open, light: { train: [r, g, b] } }: Frame): RGB => [r * (1 + open * (1.12 * k - 1)), g * (1 + open * (0.90 * k - 1)), b * (1 + open * (0.70 * k - 1))];
const LAND = ours(1);
const BANK = ours(0.62);
/** A hare must be seen in passing: it is brighter than its picture. */
const hare = ({ light: { cold: [r, g, b] } }: Frame): RGB => [r * 2.1, g * 2.1, b * 2.1];
const LONG = SMALL_JOBS.filter((job) => job.length > 10);
const SHORT = SMALL_JOBS.filter((job) => job.length <= 10);

/** A small job on a plate by the line. Which one it is depends only on where it stands, so the way back shows the same. */
class Sign implements Thing {
  readonly key: number;
  readonly mesh: Piece['mesh'];
  private readonly piece: Piece;
  private readonly x: number;
  private readonly glow: RGB = [0, 0, 0];
  private readonly tell: (turn: number) => ReturnType<typeof words.small>;
  constructor(stage: Stage, kit: Kit, [long, x, d, y]: number[], tell: (turn: number) => ReturnType<typeof words.small>) {
    this.x = x!;
    this.tell = tell;
    this.key = d!;
    this.piece = new Piece(kit, kit.part(`sign${long}`), stage.uniforms, { key: d!, x: x!, y: y!, words: { map: tell(0), face: FACE[long!]! }, light: { warm: () => this.glow } });
    this.mesh = this.piece.mesh;
  }
  update(f: Frame, mark: number): boolean {
    const x = mark + this.x - f.at;
    // Our windows are brightest straight across.
    this.glow.fill(f.light.train[0] * (0.24 + 0.52 * Math.exp(-((x / 4.6) ** 2))));
    (this.piece.mesh.material as ReturnType<typeof blended>).uniforms.tWords!.value = this.tell(Math.round(mark / TURN));
    return this.piece.update(f, mark);
  }
  dispose(): void { this.piece.dispose(); }
}

/** Willows, stacks and shrubs out of the kit, put where a list says: kind, metres from the mark, from the window, lift, size. `own`: how one of them takes the light; `place`: the painter's place of what stands so far away. */
export function stand(stage: Stage, kit: Kit, list: number[][], own: (part: string) => Pick<PieceOptions, 'light' | 'wash'> = () => ({}), place = (d: number): number => d): Thing[] {
  return list.map(([kind, x, d, y, k], i) => {
    const [part, from, sway] = KINDS[kind!]!;
    return new Piece(kit, kit.part(part), stage.uniforms, { key: place(d!) + i * 1e-3, x: x!, y: y!, z: from * k! - d!, scale: k!, sway: 0.0011 * sway, foot: 1.6, phase: x! * 2.4 + d!, ...own(part) });
  });
}

const mod = (n: number, m: number): number => ((n % m) + m) % m;

export interface Fields {
  /** The stretch itself, its blocks in turn. */
  turns: Spec[];
  /** Out of a town into the fields (night only), into a wood (night only), out of a wood (morning only). */
  outOfTown?: Spec;
  intoWood?: Spec;
  outOfWood?: Spec;
}

/**
 * Specs of the open country. `kit`: `fields` or `fields_dawn`; its name is the name of the country too. `trees`: the wood's kit, for the edge of the wood.
 */
export function fields(stage: Stage, kit: Kit, trees: Kit, air: Air = FIELDS): Fields {
  const drawn = new Map<string, ReturnType<typeof words.small>>();
  const plate = (list: string[], n: number, long: boolean): ReturnType<typeof words.small> => {
    const text = list[mod(n, list.length)]!;
    let map = drawn.get(text);
    if (!map) drawn.set(text, map = words.small(text, long, 8));
    return map;
  };
  // In the morning these pictures take the last of the moonlight for daylight, so that the wood behind us and the fog meet them without an edge.
  const morning = kit.name !== 'fields';
  const light: PieceOptions['light'] = morning ? { day: skylit } : { train: LAND };
  // A phone sees less of the sky: the moon stands nearer to the middle there, or nobody would see it.
  const moon = (): Air['moon'] => [Math.min(air.moon[0], 0.66 * stage.half()), air.moon[1]];
  const sky: Air = air.moonPower ? { ...air, get moon() { return moon(); }, get toward(): RGB { return [...moon(), -1]; } } : air;
  /** `open`: whether open land goes on past its ends. */
  const block = (name: string, half: number, more: () => Thing[] = () => [], wooded = false, open: Spec['open'] = [true, true]): Spec => ({
    name, left: half, right: half, air: sky, country: kit.name, ...(wooded && { far: BACK }), ...(!morning && { open }),
    ready: () => kit.has(['go']) && (!wooded || trees.has(['go'])),
    build: () => [
      new Piece(kit, kit.part(`${name}_field`), stage.uniforms, { key: 100.03, wash: WASH, light: wooded ? {} : light }),
      new Piece(kit, kit.part(`${name}_bank`), stage.uniforms, { key: 7.53, glint: true, wash: WASH, light: morning ? (wooded ? {} : light) : { train: BANK } }),
      ...stand(stage, kit, kit.things[name] ?? [], (part) => ({ wash: WASH, light: part === 'hare' && !morning ? { ...light, cold: hare } : light })),
      ...(kit.things[`${name}_signs`] ?? []).map((at, i) => new Sign(stage, kit, at, (turn) => (at[0] ? plate(LONG, turn * 2 + (i >> 1), true) : plate(SHORT, turn, false)))),
      ...(!wooded ? [] : !morning ? grow(stage, trees, kit.things[`${name}_wood`]!) : kit.things[`${name}_wood`]!.map(([kind, x, d, y, k], i) => new Piece(trees, trees.part(`tree${kind}`), stage.uniforms, {
        key: d! + i * 1e-3, x: x!, y: y!, z: 14 * k! - d!, scale: k!, sway: 0.00016 / k!, phase: x! * 2.4 + d!, light: { cold: moonlit },       // as `grow` does it, in the light of the morning
      }))),
      ...more(),
    ],
  });
  const piece = (name: string, key: number): Piece => new Piece(kit, kit.part(name), stage.uniforms, { key, wash: WASH, light });
  const has = (name: string): boolean => kit.parts.has(name);

  // In the morning only the first field is passed again: its way is short, and the light alone makes it new.
  const turns = morning ? [block('fa', 16)] : [
    block('fa', 16),
    block('fb', 16, () => [
      piece('fb_reeds', 13.4), piece('fb_bridge', 12.5), piece('fb_rushes', 11.6),
      ...(has('near_pole') ? [new Piece(kit, kit.part('near_pole'), stage.uniforms, { key: 3.25, x: -13.4, spill: 0.12 })] : []),
    ]),
    block('fc', 16, () => {
      const [x, y, d] = kit.things.fc_fire![0]!;
      const candle: Lamp = { at: [x!, y!, -d!], power: 0.2, colour: [1, 0.52, 0.2], cone: [0, 0, 1, -1] };
      return [
        piece('fc_fence', 12.9), piece('fc_shrine', 12.3),
        halo(stage, 12.2, candle, { halo: 0.5, core: 0.045, size: [0.8, 0.8], shift: [0, 0] }, (f) => (f.calm ? 1 : 0.9 + 0.12 * Math.sin(f.time * 9.1) * Math.sin(f.time * 3.7 + 2))),
      ];
    }),
  ];
  const out: Fields = { turns };
  // Which edges there are, the kit knows once it is here; the specs exist before that.
  if (kit.name === 'fields') { out.outOfTown = block('fs', 6, undefined, false, [false, true]); out.intoWood = block('fe', 12, undefined, true, [true, false]); }
  else out.outOfWood = block('fw', 12, undefined, true);
  return out;
}

/** The rows far back. Name, metres after which each repeats, painter's place, softness of its ends. */
const ROWS: [name: string, wide: number, key: number, soft: number][] = [['hills', 340, 130, 34], ['far', 208, 120, 12], ['mid', 108, 90, 5]];
const POLE = { every: 36, d: 42 };
/** What stands together in those rows and may not be cut in two: from where to where, metres from the middle of a tile; and how far from the window the row is. */
const WHOLE: Record<string, { d: number; groups: [from: number, to: number][] }> = {
  mid: { d: 55, groups: [[-28, -18], [7, 17], [30, 41]] },
  far: { d: 115, groups: [[-65, -24], [-3, 9], [19, 38], [60, 106]] },
};
/** The gap of the barn's door in the row `mid`, from the middle of a tile (halt/farm.py: barn). */
const DOOR: Lamp = { at: [12.13, 3.72, -55], power: 0, colour: [1, 0.60, 0.25], cone: [0, 0, 1, -1] };
/** Metres on both sides of a river that the rows leave free as well. */
const BESIDE = { mid: 1, far: 9 };

/** Where a row stops at a river and where it goes on, metres along the line: next to whole trees and houses, never through them. */
function cut(name: 'mid' | 'far', wide: number, { x, lean, left, right }: River, at: number): [number, number] {
  const { d, groups } = WHOLE[name]!;
  const soft = 1.2;
  const clear = (to: number, way: 1 | -1): number => {
    for (let i = 0; i < groups.length; i++) {
      const u = to - wide * Math.round(to / wide);
      const hit = groups.flatMap(([a, b]) => [-wide, 0, wide].map((n) => [a + n - soft, b + n + soft] as const)).find(([a, b]) => u > a && u < b);
      if (!hit) break;
      to += (way > 0 ? hit[1] : hit[0]) - u;
    }
    return to;
  };
  const middle = at + x + lean * d;
  return [clear(middle + left - BESIDE[name], -1), clear(middle + right + BESIDE[name], 1)];
}

/** At night the poles stand in front of the last houses of a town (85) and behind the nearer rows of a wood; in the morning they go with the rest of their country behind the sky of the valley (87). */
const lineKey = (kit: Kit): number => (kit.name === 'fields' ? 84.5 : 87.5);

/** Metres that the farther rows go on behind what follows a country. */
export const FAR_ON = 66;

/**
 * What goes along with us everywhere in this country: rows far back, telegraph poles and their wires. For `dress`.
 * `beyond`: metres the rows go on behind what comes before and after, because one can still see them there: next to a wood 70 are right, next to a town none.
 */
export function land(stage: Stage, kit: Kit, beyond: [before: number, after: number]): Thing[] {
  /** `more`: metres it goes on behind the neighbours, at most; less than nothing: it ends before them. */
  const reach = (more: number) => (at: number): [number, number] | null => {
    const r = stage.world.reach(kit.name, at);
    return r && [r[0] - Math.min(beyond[0], more), r[1] + Math.min(beyond[1], more)];
  };
  const light: PieceOptions['light'] = kit.name === 'fields' ? {} : { day: skylit };
  const far = ROWS.flatMap(([name, wide, key, soft]) => ([0, 1] as const).map((side) => new Belt(kit, kit.part(name), stage.uniforms, {
    key: key + side * 0.01, wide, side, soft, light, reach: reach(name === 'hills' ? 130 : name === 'far' ? FAR_ON : 3),
    ...(name !== 'hills' && { open: (at: number) => { const river = stage.world.river(at); return river && cut(name as 'mid' | 'far', wide, river, at); } }),
  })));
  const line = reach(44);
  const up = rising(kit, line, POLE.d + 2);
  /** Whether there is ground for a pole here: over a river the wires go in one long span. */
  const stands = (x: number, at: number): boolean => {
    const river = stage.world.river(at);
    if (!river) return true;
    const q = x - at - river.x - river.lean * POLE.d;
    return q < river.left - 1 || q > river.right + 1;
  };
  // Four poles take turns; each stands at its own mile until nobody can see it any more.
  const poles = [0, 1, 2, 3].map((slot) => {
    const piece = new Piece(kit, kit.part('pole'), stage.uniforms, { key: lineKey(kit) + slot * 0.01, light });
    // `piece`: for the motion check.
    const pole = {
      key: piece.key, mesh: piece.mesh, piece, dispose: () => piece.dispose(),
      update(f: Frame): boolean {
        const n = slot + 4 * Math.round((f.at / POLE.every - slot) / 4);
        const r = line(f.at);
        piece.shown = up(f);
        return !!r && n * POLE.every > r[0] + 1 && n * POLE.every < r[1] - 1 && stands(n * POLE.every, f.at) && piece.update(f, n * POLE.every);
      },
    };
    return pole;
  });
  // Light stands in the door of the barn in the nearest row, and in the mist before it.
  const [, wide, key] = ROWS[2]!;
  const row = reach(3);
  const lit = rising(kit, row, -DOOR.at[2]);
  const door = halo(stage, key - 0.1, DOOR, { halo: 1.4, core: 0.05, size: [3.6, 2.8], shift: [0, -0.3], floor: DOOR.at[1] - 1.75 }, (f, at) => {
    const x = DOOR.at[0] + wide * Math.round((f.at - DOOR.at[0]) / wide);
    const [r, river] = [row(f.at), stage.world.river(f.at)];
    const gap = river && cut('mid', wide, river, f.at);
    at.x = x - f.at;
    return r && x > r[0] && x < r[1] && !(gap && x > gap[0] && x < gap[1]) ? lit(f) : 0;
  });
  return [...far, ...poles, wires(stage, lineKey(kit), line, up, stands), glade(stage, kit, reach(-8)), ...(kit.name === 'fields' ? [door] : [])];
}

// ---------- the light on the snow ----------
const gladeVertex = /* glsl */ `${HEAD}
uniform mat4 uViewProj;
uniform vec3 uEye;
uniform float uHalf;
in vec3 position;
out vec3 vP;
void main() {
  // A sheet across the view, from the bank up to where the land ends.
  vP = vec3(uEye.x + position.x * uHalf * 20.0, uEye.y + mix(-0.250, 0.004, position.y * 0.5 + 0.5) * 20.0, uEye.z - 20.0);
  gl_Position = uViewProj * vec4(vP, 1.0);
}
`;
const gladeFragment = /* glsl */ `${HEAD}
${NOISE}
uniform vec3 uEye;
uniform vec3 uToward;       // to the moon, or to the sun
uniform vec3 uShine;
uniform float uGrit;        // how bright single crystals are
uniform vec2 uLand;         // from where to where, metres from the carriage
uniform vec4 uRiver;        // where the land goes down to a river: its middle at our window, how it leans, where the land ends on both sides of it
uniform float uOdo;
in vec3 vP;
out vec4 frag;
void main() {
  vec3 dir = normalize(vP - uEye);
  float slope = dir.y / -dir.z;
  // The land rises a little from the line on: 0.42 m, and 35 mm more with every metre beyond 13.5.
  float d = slope * 13.5 < 0.42 - uEye.y ? (uEye.y - 0.42) / -slope : (uEye.y + 0.0525) / max(0.035 - slope, 0.0005);
  vec2 g = vec2(uEye.x + dir.x / -dir.z * d + uOdo, d);
  vec3 h = normalize(uToward - dir);
  vec2 lean = h.xz / h.y;
  // The crust is wavy: the path of light on it is broad and ragged.
  float wave = vnoise(vec3(g * vec2(0.55, 0.30), 3.0)) - 0.5 + 0.5 * (vnoise(vec3(g * vec2(1.9, 0.8), 9.0)) - 0.5);
  lean.x += 0.34 * wave;
  // Close by, the plough has thrown the snow up in heaps: no path there.
  float path = exp(-dot(lean, lean) / 0.30) * smoothstep(-0.235, -0.150, slope);
  float land = smoothstep(uLand.x - 9.0, uLand.x + 9.0, g.x - uOdo) * smoothstep(uLand.y + 9.0, uLand.y - 9.0, g.x - uOdo);
  float q = g.x - uOdo - uRiver.x - uRiver.y * d;
  land *= 1.0 - smoothstep(uRiver.z - 3.0, uRiver.z + 5.0, q) * smoothstep(uRiver.w + 3.0, uRiver.w - 5.0, q);
  // Crystals: each has its own lean and shows only where the light comes back just so.
  // The farther, the larger, so that none is smaller than what the eye tells apart; seen from here each is as high as it is wide.
  float size = exp2(ceil(log2(max(d, 9.0) / 9.0)));
  vec2 cell = vec2(g.x / 0.030, log(d) * 85.0) / size;
  vec2 id = floor(cell);
  float r = hash(id + 11.0);
  vec2 own = (vec2(hash(id + 3.0), hash(id + 5.0)) - 0.5) * 1.5;
  float hit = smoothstep(0.17, 0.02, length(h.xz / h.y - own)) * step(0.80, r);
  float grain = smoothstep(0.46, 0.12, length(fract(cell) - 0.5));
  frag = vec4((uShine * path + uGrit * hit * grain * smoothstep(9.0, 13.0, d)) * land, 0.0);
}
`;

/** Moonlight comes back from the crust of the snow toward us, and so does the first sun: a broad path under it, with single crystals. It only lifts what is lit, so shadows stay. */
function glade(stage: Stage, kit: Kit, line: (at: number) => [number, number] | null): Thing {
  const up = rising(kit, line, 80);
  const toward = new Vector3();
  const shine = new Vector3();
  const land = new Vector2();
  const river = new Vector4();
  const m = blended(gladeVertex, gladeFragment, { uViewProj: stage.uniforms.uViewProj!, uEye: stage.uniforms.uEye!, uOdo: stage.uniforms.uOdo!, uHalf: { value: 1 }, uToward: { value: toward }, uShine: { value: shine }, uGrit: { value: 0 }, uLand: { value: land }, uRiver: { value: river } });
  m.blendSrc = DstColorFactor;
  m.blendDst = OneFactor;
  m.blendSrcAlpha = ZeroFactor;
  m.blendDstAlpha = OneFactor;
  return new Live(99.5, QUAD, m, (f, _x, u) => {
    const r = line(f.at);
    const show = up(f);
    if (!r) return false;
    land.set(r[0] - f.at, r[1] - f.at);
    if (land.y < -f.half * 80 || land.x > f.half * 80) return false;
    const water = stage.world.river(f.at);
    if (water) river.set(water.x, water.lean, water.left, water.right); else river.set(1e6, 0, 0, 0);
    const { moon, moonPower, sunAt, sunPower } = stage.world.air(f.at);
    const by = moonPower * f.light.cold[0] > sunPower ? 'moon' : 'sun';
    if (by === 'moon') { toward.set(moon[0], moon[1], -1); const k = moonPower * show; shine.set(0.62, 0.66, 0.68).multiplyScalar(k); u.uGrit!.value = 2.6 * k; }
    else { toward.set(sunAt[0], Math.max(0.01, sunAt[1]), -1); const k = Math.max(0, Math.min(1, sunAt[1] / 0.06)) * sunPower * show; shine.set(0.75, 0.62, 0.42).multiplyScalar(k); u.uGrit!.value = 3 * k; }
    toward.normalize();
    u.uHalf!.value = f.half * 1.05;
    return shine.x > 0.003;
  });
}

// ---------- the wires ----------
/** Where they hang on a pole: metres along the track, height, distance. */
const CUPS = [-0.42, -0.22, 0.22, 0.42].flatMap((j) => ([[0.35, 1.9], [0.95, 1.75]] as const).map(([down, w]) => new Vector3(0.045 + j * w * Math.cos(0.52), 1.4175 + 6.6 - down + 0.22, -(POLE.d - 0.1 + j * w * Math.sin(0.52)))));
const SPANS = 4;
const STEPS = 12;

const wireVertex = /* glsl */ `${HEAD}
${AIR}
uniform mat4 uViewProj;
uniform float uPole[${SPANS + 1}];       // where the poles stand, metres from the carriage
uniform vec2 uLine;          // where the line begins and ends
uniform vec3 uCup[${CUPS.length}];
uniform vec2 uView;
uniform float uPixel;
uniform float uScale;
in vec3 position;            // which span and how far along it, which wire, which side
out float vSide;
out vec3 vMist;
out float vThrough;
out float vWide;
vec3 hang(float t) {
  int n = min(int(t), ${SPANS - 1});
  float s = t - float(n), wide = uPole[n + 1] - uPole[n];
  vec3 p = uCup[int(position.y + 0.5)];
  p.x += uPole[n] + s * wide;
  // The wider the span, the tighter they were drawn: over a river they hang deeper, not down to the ice.
  p.y -= (0.86 * wide / ${POLE.every}.0 + 0.05 * position.y) * 4.0 * s * (1.0 - s);
  return p;
}
void main() {
  int n = min(int(position.x), ${SPANS - 1});
  vec3 p = hang(position.x);
  vec4 c = uViewProj * vec4(p, 1.0);
  vec4 e = uViewProj * vec4(hang(position.x < ${SPANS}.0 - 0.05 ? position.x + 0.02 : position.x - 0.02), 1.0);
  float ratio = uPixel / uScale;
  vec2 way = normalize((e.xy / e.w - c.xy / c.w) * uView);
  // Three real pixels wide and soft at both sides: it never breaks up, however thin it is.
  float half_ = 1.5 / ratio;
  c.xy += vec2(-way.y, way.x) * position.z * half_ * 2.0 / uView * c.w;
  vSide = position.z * 1.5;
  vWide = clamp(0.034 * uPixel * 1236.0 / -p.z * 0.5, 0.18, 1.0);
  vThrough = exp(-mistDepth(p));
  vMist = mistColour(normalize(p - uEye)) * (1.0 - vThrough);
  gl_Position = uPole[n] > uLine.x && uPole[n + 1] < uLine.y ? c : vec4(2.0, 2.0, 2.0, 1.0);
}
`;
const wireFragment = /* glsl */ `${HEAD}
uniform vec3 uFrostLight;
uniform float uShow;
in float vSide;
in vec3 vMist;
in float vThrough;
in float vWide;
out vec4 frag;
void main() {
  float a = clamp(vWide + 0.5 - abs(vSide), 0.0, 1.0) * min(1.0, vWide * 2.0) * uShow;
  if (a < 0.004) discard;
  frag = vec4((uFrostLight * vThrough + vMist) * a, a);
}
`;

function wires(stage: Stage, key: number, line: (at: number) => [number, number] | null, up: (f: Frame) => number, stands: (x: number, at: number) => boolean): Thing {
  const at: number[] = [];
  const faces: number[] = [];
  for (let w = 0; w < CUPS.length; w++) for (let s = 0; s < SPANS; s++) for (let k = 0; k <= STEPS; k++) {
    const i = at.length / 3;
    // The last knot of a span belongs to it, not to the next one.
    const t = s + Math.min(k / STEPS, 0.9999);
    at.push(t, w, -1, t, w, 1);
    if (k < STEPS) faces.push(i, i + 1, i + 2, i + 2, i + 1, i + 3);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(at), 3));
  g.setIndex(faces);
  const u = stage.uniforms;
  const frost = new Vector3();
  const place = new Vector2();
  const poles = Array.from({ length: SPANS + 1 }, () => 0);
  return new Live(key - 0.01, g, blended(wireVertex, wireFragment, {
    ...stage.air(), uView: u.uView ?? { value: new Vector2() }, uPixel: u.uPixel!, uScale: u.uScale!, uPole: { value: poles }, uLine: { value: place }, uCup: { value: CUPS }, uFrostLight: { value: frost }, uShow: { value: 1 },
  }), (f, _x, own) => {
    const r = line(f.at);
    own.uShow!.value = up(f);
    if (!r) return false;
    // The nearest pole, two before it, two behind it.
    let n = Math.round(f.at / POLE.every);
    while (!stands(n * POLE.every, f.at)) n--;
    for (let k = 0; k < SPANS / 2; k++) do n--; while (!stands(n * POLE.every, f.at));
    for (let k = 0; k <= SPANS; k++) { poles[k] = n * POLE.every - f.at; do n++; while (!stands(n * POLE.every, f.at)); }
    place.set(r[0] - f.at, r[1] - f.at);
    const { cold, day, sun } = f.light;
    // Against the sun a wire is a dark line with a little of its light along the edge.
    frost.set(0.115 * cold[0] + 0.34 * day[0] + 0.03 * sun[0], 0.155 * cold[1] + 0.34 * day[1] + 0.03 * sun[1], 0.185 * cold[2] + 0.34 * day[2] + 0.03 * sun[2]);
    return true;
  });
}
