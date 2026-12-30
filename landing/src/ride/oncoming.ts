/**
 * The night express the other way: it comes on the second track between the fields and the halt, while the glass is free of words.
 * It runs at its own even pace, is put on the line and taken off it where nobody sees it, and passes once on every way there.
 */
import { DstColorFactor, OneFactor, Vector3, Vector4, ZeroFactor } from 'three';
import type { Air, RGB } from './air.ts';
import type { Driver } from './driver.ts';
import { QUAD, blended } from './gl.ts';
import { HEAD, NOISE } from './glsl.ts';
import { halo } from './live.ts';
import type { Kit } from './load.ts';
import { type Frame, Live, Piece, type Thing } from './piece.ts';
import type { Stage } from './stage.ts';

/** Metres a second, toward us. */
export const PACE = 17;
/** The engine with its tender, and one coach from buffer to buffer, metres. */
const ENGINE = 17;
const COACH = 18;
/** What shines out of it on our side, one after the other: from where to where, metres from its front, and how strongly. */
const LIGHTS: [from: number, to: number, light: RGB][] = [
  [10.8, 13.2, [1.10, 0.34, 0.07]],       // the fire in the cab
  [19.6, 26.4, [0.86, 0.60, 0.33]],       // the mail van: they sort letters behind three of its windows
  [36.0, 52.0, [0.90, 0.56, 0.26]],       // second class
  [54.0, 70.0, [0.17, 0.10, 0.05]],       // the sleeping car, nearly dark
  [72.0, 88.0, [1.25, 0.70, 0.30]],       // the dining car
];
export const LONG = ENGINE + 4 * COACH;
/** The side of its coaches, metres from the window. */
const SIDE = 3.1;
/** Its lamp and its far side stand this much farther: that is how far aside one sees it. */
const DEEP = 6.1;
/** It is put on the line so far ahead of us, metres. */
const AHEAD = 26;
/** Snow whirls after it for so many metres. */
const WAKE = 9;
/** Metres before our stop where the halt begins: nothing of the train may be left when that comes into the window. */
export const HALT = 24;
/** Seconds from when the reader goes on until the words are off the glass, and from one train to the next: a reader may go back and forth. */
const PAUSE = 0.55;
export const REST = 25;
/** How much of its windows' light gets into our compartment. */
const GLOW = 2.6;

const smooth = (from: number, to: number, v: number): number => { const t = Math.min(1, Math.max(0, (v - from) / (to - from))); return t * t * (3 - 2 * t); };

/** When it comes, where it is, and what it does to us. No drawing here, so it can be tested. */
export class Oncoming {
  /** Where its lamp is, metres along the line; the coaches follow at greater numbers. */
  head = 0;
  on = false;
  /** Seconds since it is on the line. */
  age = 0;
  /** How far our own carriage gives way, metres: the air between two trains pushes, then pulls. */
  sway = 0;
  private rate = 0;
  private free = 0;
  private rest = Infinity;
  private met = false;

  /**
   * `way`: whether we are on the way on which it comes, once each time; `free`: whether it may be put on the line now;
   * `room`: metres to our stop, if that is known; `speed`: the most we do on this way.
   */
  step(seconds: number, at: number, way: boolean, free: boolean, room: number | undefined, speed: number, half: number): void {
    if (!way) this.met = false;
    this.free = way && free ? this.free + seconds : 0;
    const ahead = Math.max(AHEAD, half * DEEP + 12);
    // Better none than one that is still there when the next place comes into the window.
    const over = ((ahead + LONG + WAKE + half * DEEP + 1) / (speed + PACE)) * speed;
    this.rest += seconds;
    if (!this.met && !this.on && this.free > PAUSE && this.rest > REST && room !== undefined && room > over + HALT + half * DEEP + 1) {
      this.on = this.met = true;
      this.age = 0;
      this.head = at + ahead;
    }
    let push = 0;
    if (this.on) {
      this.age += seconds;
      this.head -= PACE * seconds;
      const u = at - this.head;
      push = Math.exp(-((u / 3) ** 2)) - 0.7 * Math.exp(-(((u - LONG) / 3) ** 2));
      this.rest = 0;
      if (u - LONG - WAKE > half * DEEP + 1) this.on = false;
    }
    // Our springs: a little more than one swing a second, soon at rest.
    const t = Math.min(seconds, 0.05);
    this.rate += (push * 0.9 - 62 * this.sway - 5.2 * this.rate) * t;
    this.sway += this.rate * t;
  }

  /** Along with our own train for one more moment. `meets`: it comes on the way to where we go now; `ready`: its pictures are here. */
  beside(driver: Driver, meets: boolean, ready: boolean, seconds: number, half: number): void {
    const { x, v } = driver.train;
    const at = driver.mark(driver.leg);
    // Only on the way there, on the open line before it, and while we run ourselves.
    const free = ready && driver.here === driver.leg - 1 && !driver.tunnel && !driver.held && v > 6;
    this.step(seconds, x, meets && driver.here < driver.leg, free, at === undefined ? undefined : at - x, driver.top, half);
    driver.beside = this.on;
  }

  /** Off the line at once: only where nobody sees it go. */
  clear(): void { this.on = false; this.sway = this.rate = this.free = 0; }

  /** Whether anything of it, its light on the snow included, is in a window that shows so much. */
  seen(at: number, half: number): boolean {
    if (!this.on) return false;
    const edge = half * DEEP + 1;
    return this.head - 18 < at + edge && this.head + LONG + WAKE > at - edge;
  }

  /** Share of the window it stands in front of. */
  cover(at: number, half: number): number {
    if (!this.on) return 0;
    const edge = half * SIDE;
    return Math.max(0, Math.min(edge, this.head + LONG - at) - Math.max(-edge, this.head - at)) / (2 * edge);
  }

  /** What it throws into our compartment. It changes from coach to coach, never from window to window: that would flicker. */
  light(at: number): RGB {
    const out: RGB = [0, 0, 0];
    if (!this.on) return out;
    const u = at - this.head;
    const add = (share: number, light: RGB): void => light.forEach((v, k) => { out[k]! += v * share; });
    for (const [from, to, light] of LIGHTS) add(GLOW * smooth(from - 1.6, from + 1.6, u) * smooth(to + 1.6, to - 1.6, u), light);
    // Its lamp shines past us before it is here.
    add(0.55 * smooth(-15, -2, u) * smooth(1, -1, u) * smooth(0, 0.5, this.age), [1, 0.86, 0.62]);
    return out;
  }
}

// ---------- how it looks ----------
/** The picture of it. It is never seen but rushing past, so it was drawn out along the track before it was packed. */
class Express implements Thing {
  readonly key: number;
  readonly mesh: Piece['mesh'];
  private readonly piece: Piece;
  private readonly train: Oncoming;
  private readonly ours: RGB = [0, 0, 0];
  constructor(stage: Stage, kit: Kit, train: Oncoming) {
    this.train = train;
    this.key = 2.8;
    // Our own window lays a patch of light on its side, no more than that: the coaches are dark.
    this.piece = new Piece(kit, kit.part('train'), stage.uniforms, { key: this.key, spill: 0.22, light: { train: ({ light }) => { this.ours.fill(light.train[0] * 0.2); return this.ours; } } });
    this.mesh = this.piece.mesh;
  }
  update(f: Frame): boolean { return this.train.on && !f.calm && this.piece.update({ ...f, speed: 0 }, this.train.head); }
  dispose(): void { this.piece.dispose(); }
}

const veilVertex = /* glsl */ `${HEAD}
uniform mat4 uViewProj;
uniform vec3 uTrain;       // its front, metres from us; half of what the window shows there; seconds
in vec3 position;
out vec2 vP;
void main() {
  vP = vec2(mix(max(uTrain.x, -uTrain.y), min(uTrain.x + ${(LONG + WAKE).toFixed(1)}, uTrain.y), position.x * 0.5 + 0.5), mix(0.9, 5.4, position.y * 0.5 + 0.5));
  gl_Position = uViewProj * vec4(vP, -${(SIDE - 0.1).toFixed(2)}, 1.0);
}
`;
// Steam flies back over the first coaches; behind the last one the wind of it whirls up powder.
const veilFragment = /* glsl */ `${HEAD}
${NOISE}
uniform vec3 uTrain;
uniform vec3 uMoonlight;
uniform float uOwn;        // the lamp in our own compartment
in vec2 vP;
out vec4 frag;
const float LONG = ${LONG.toFixed(1)};
void main() {
  float u = vP.x - uTrain.x, y = vP.y;
  float drift = 0.65 * vnoise(vec3(u * 0.42, y * 1.3 + 0.20 * u, uTrain.z * 0.7)) + 0.35 * vnoise(vec3(u * 1.1, y * 3.1 + 0.3 * u, uTrain.z));
  float steam = smoothstep(1.2, 4.0, u) * smoothstep(48.0, 16.0, u) * smoothstep(2.95, 3.85, y + 0.012 * u) * smoothstep(0.30, 0.72, drift);
  float wake = smoothstep(LONG - 9.0, LONG, u) * exp(-max(u - LONG, 0.0) / 3.2) * smoothstep(${(LONG + WAKE).toFixed(1)}, ${(LONG + WAKE - 3).toFixed(1)}, u) * smoothstep(3.6, 1.8, y) * smoothstep(0.25, 0.75, drift);
  float a = 0.5 * steam + 0.55 * wake;
  if (a < 0.004) discard;
  // A little of our own light, and of the red lamps in the powder.
  vec3 c = uMoonlight * 0.8 + vec3(1.0, 0.70, 0.42) * 0.05 * uOwn + vec3(0.30, 0.018, 0.006) * exp(-abs(u - LONG - 0.8) * 0.9) * exp(-abs(y - 2.2) * 2.0);
  frag = vec4(c * a, a * 0.8);
}
`;

// Its lamp on the snow: it lifts what lies there, as the moon does.
const sweepVertex = /* glsl */ `${HEAD}
uniform mat4 uViewProj;
uniform vec3 uEye;
uniform float uHalf;
in vec3 position;
out vec3 vP;
void main() {
  vP = vec3(uEye.x + position.x * uHalf * 20.0, uEye.y + mix(-0.340, 0.004, position.y * 0.5 + 0.5) * 20.0, uEye.z - 20.0);
  gl_Position = uViewProj * vec4(vP, 1.0);
}
`;
const sweepFragment = /* glsl */ `${HEAD}
uniform vec3 uEye;
uniform vec2 uBeam;        // where the lamp is, metres from us; how bright
in vec3 vP;
out vec4 frag;
void main() {
  vec3 dir = normalize(vP - uEye);
  float slope = dir.y / -dir.z;
  float d = min((uEye.y - 0.42) / max(-slope, 0.004), 90.0);
  float ahead = uBeam.x - (uEye.x + dir.x / -dir.z * d);       // metres in front of the lamp
  float aside = (d - 4.6) / max(ahead, 0.1);
  float beam = smoothstep(0.0, 3.0, ahead) * exp(-aside * aside / 0.14) / (1.0 + ahead * ahead / 420.0);
  frag = vec4(vec3(1.0, 0.86, 0.62) * uBeam.y * beam, 0.0);
}
`;

/** `air`: the hour outside. */
export function oncoming(stage: Stage, kit: Kit, train: Oncoming, air: () => Air): Thing[] {
  const { uViewProj, uEye } = stage.uniforms as { uViewProj: { value: unknown }; uEye: { value: Vector3 } };
  const at = new Vector3();
  const sky = new Vector3();
  const veil = new Live(2.7, QUAD, blended(veilVertex, veilFragment, { uViewProj, uEye, uTrain: { value: at }, uMoonlight: { value: sky }, uOwn: { value: 1 } }), (f, _x, u) => {
    const x = train.head - f.at;
    const edge = f.half * SIDE + 0.4;
    if (!train.on || f.calm || x > edge || x + LONG + WAKE < -edge) return false;
    at.set(x, edge, f.time);
    const { cold, day, lamp } = air();
    sky.set(0.076 * cold + 0.62 * day[0], 0.157 * cold + 0.62 * day[1], 0.200 * cold + 0.62 * day[2]);
    u.uOwn!.value = lamp;
    return true;
  });
  const beam = new Vector4();
  const m = blended(sweepVertex, sweepFragment, { uViewProj, uEye, uHalf: { value: 1 }, uBeam: { value: beam } });
  m.blendSrc = DstColorFactor;
  m.blendDst = OneFactor;
  m.blendSrcAlpha = ZeroFactor;
  m.blendDstAlpha = OneFactor;
  const sweep = new Live(7.4, QUAD, m, (f, _x, u) => {
    const x = train.head - f.at;
    if (!train.on || f.calm || x < -f.half * 8) return false;
    beam.set(x, 5 * smooth(0, 0.7, train.age), 0, 0);
    u.uHalf!.value = f.half * 1.05;
    return true;
  });
  const glare = halo(stage, 3.4, { at: [0, 3.3, -4.6], power: 1, colour: [1, 0.87, 0.64], cone: [-1, -0.05, 0.10, 0.90] }, { halo: 6, core: 0.16, size: [9, 3.4], shift: [-5.5, -0.3] }, (f, p) => {
    if (!train.on || f.calm) return 0;
    p.x = train.head - f.at;
    // It dazzles while we look into it; from the side it is a faint beam in the frosty air.
    return p.x < -4 ? 0 : smooth(0, 0.6, train.age) * (0.22 + 0.78 * smooth(-1, 5, p.x));
  });
  return [sweep, glare, new Express(stage, kit, train), veil];
}
