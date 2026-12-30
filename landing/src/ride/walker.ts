/**
 * The deputy walking beside the train: one picture for every sixteenth of a double step. Between two pictures his feet go on
 * as his steps have it, so the foot that stands never slides on the snow; everything else of him follows the way that was
 * measured between the two (blender/walkflow.py), so they lie on each other while they melt and the walk has no visible frames.
 */
import { DataTexture, LinearFilter, Matrix4, RGFormat, UnsignedByteType, Vector2, Vector3, Vector4 } from 'three';
import { QUAD, blended } from './gl.ts';
import { AIR, DECODE, HEAD, NOISE } from './glsl.ts';
import { type Glow, halo } from './live.ts';
import type { Kit, Part } from './load.ts';
import { type Frame, Live, Piece, type Thing } from './piece.ts';
import { type Stage, turn } from './stage.ts';
import type { Lamp } from './world.ts';

/** Where he is. */
export interface Walk {
  /** Metres along the line; not a number while he is nowhere near. */
  x: number;
}

const vertex = /* glsl */ `${HEAD}
${AIR}
uniform mat4 uViewProj;
uniform vec4 uSpan;       // the picture round him: left, right, bottom, top, metres
uniform vec2 uPut;        // x from the carriage, z
in vec3 position;
out vec2 vOwn;
out vec4 vMist;
void main() {
  vec2 k = position.xy * 0.5 + 0.5;
  vOwn = vec2(mix(uSpan.x, uSpan.y, k.x), mix(uSpan.z, uSpan.w, k.y));
  vec3 p = vec3(uPut.x + vOwn.x, vOwn.y, uPut.y);
  float through = exp(-mistDepth(p));
  vMist = vec4(mistColour(normalize(p - uEye)) * (1.0 - through), through);
  gl_Position = uViewProj * vec4(p, 1.0);
}
`;

const fragment = /* glsl */ `${HEAD}
${DECODE}
uniform sampler2D tSheet;
uniform vec4 uSpan;
uniform vec4 uDay[2];     // the two nearest pictures of the step: where they lie on the sheet, in daylight and by his lantern
uniform vec4 uLan[2];
uniform vec4 uFeet[2];    // where his feet are in each: right x, y, left x, y
uniform vec2 uRise;       // and how high the body is
uniform float uMix;
uniform vec3 uGain[2];
uniform sampler2D tFlow;  // one field of knots over the other, from each picture to the next
uniform vec4 uFlow;       // how many knots across and up, which of the fields, metres to either side
in vec2 vOwn;
in vec4 vMist;
out vec4 frag;

vec2 flow(vec2 p) {
  vec2 k = vec2((p.x - uSpan.x) / (uSpan.y - uSpan.x), (uSpan.w - p.y) / (uSpan.w - uSpan.z)), half_ = 0.5 / uFlow.xy;
  k = clamp(k, half_, 1.0 - half_);
  return (texture(tFlow, vec2(k.x, (uFlow.z + k.y) / FIELDS)).rg * 255.0 - 128.0) / 127.0 * uFlow.w;
}

/** How far this point has come since the picture was taken: the feet by their steps, the coat and the body only up and down. */
vec2 way(vec2 p, vec4 feet, vec4 now, float rise) {
  vec2 r = p - now.xy, l = p - now.zw;
  float a = 1.0 / (dot(r, r) + 0.004), b = 1.0 / (dot(l, l) + 0.004);
  vec2 low = ((now.xy - feet.xy) * a + (now.zw - feet.zw) * b) / (a + b);
  return mix(vec2(0.0, rise), low, smoothstep(0.80, 0.50, p.y));
}

vec4 look(vec4 day, vec4 lan, vec2 p) {
  vec2 uv = clamp(vec2((p.x - uSpan.x) / (uSpan.y - uSpan.x), (uSpan.w - p.y) / (uSpan.w - uSpan.z)), 0.003, 0.997);
  vec4 c = texture(tSheet, day.xy + uv * day.zw);
  vec3 s = light(c.rgb, 1.0) * uGain[0] + light(texture(tSheet, lan.xy + uv * lan.zw).rgb, 1.0) * uGain[1];
  return vec4(s * c.a, c.a);
}

void main() {
  vec4 now = mix(uFeet[0], uFeet[1], uMix);
  float rise = mix(uRise.x, uRise.y, uMix);
  vec2 on = flow(vOwn - way(vOwn, 0.5 * (uFeet[0] + uFeet[1]), now, rise - 0.5 * (uRise.x + uRise.y)));
  vec4 c = mix(look(uDay[0], uLan[0], vOwn - way(vOwn, uFeet[0], now, rise - uRise.x) - uMix * on), look(uDay[1], uLan[1], vOwn - way(vOwn, uFeet[1], now, rise - uRise.y) + (1.0 - uMix) * on), uMix);
  if (c.a < 0.004) discard;
  frag = vec4(c.rgb * vMist.a + vMist.rgb * c.a, c.a);
}
`;

/** What he does to the snow: the lantern lights it, his boots and his coat keep the sky off it. */
const snowVertex = /* glsl */ `${HEAD}
${AIR}
uniform mat4 uViewProj;
uniform vec3 uPlace;      // x from the carriage, height of the path, z
in vec3 position;
out vec3 vP;
out vec2 vEdge;
out float vThrough;
void main() {
  vEdge = position.xy;
  vP = uPlace + vec3(position.x * 2.6 + 0.3, 0.0, position.y * 1.5);
  vThrough = exp(-mistDepth(vP));
  gl_Position = uViewProj * vec4(vP, 1.0);
}
`;

const snowFragment = /* glsl */ `${HEAD}
uniform vec3 uPlace;
uniform vec3 uLamp;
uniform vec3 uColour;
uniform vec4 uStep;       // his feet now: right x, height over the snow, left x, height
in vec3 vP;
in vec2 vEdge;
in float vThrough;
out vec4 frag;
float under(vec2 p, float x, float up) { vec2 o = (p - vec2(x, 0.0)) / vec2(0.20 + up, 0.075 + 0.5 * up); return exp(-dot(o, o)) * smoothstep(0.24, 0.0, up); }
void main() {
  vec3 q = uLamp - vP;
  float r2 = dot(q, q) + 0.01;
  float edge = smoothstep(1.0, 0.45, length(vEdge));
  vec2 p = vP.xz - uPlace.xz;
  float coat = exp(-dot(p / vec2(0.52, 0.26), p / vec2(0.52, 0.26)));
  float dark = clamp(0.62 * under(p, uStep.x, uStep.y) + 0.62 * under(p, uStep.z, uStep.w) + 0.34 * coat, 0.0, 0.85) * edge;
  frag = vec4(uColour * q.y / (r2 * sqrt(r2)) * edge * (1.0 - dark) * vThrough, dark * vThrough);
}
`;

/** The prints of his boots: they lie where he has put his feet, from the moment he does. */
const printVertex = /* glsl */ `${HEAD}
${AIR}
uniform mat4 uViewProj;
uniform vec4 uPath;       // half the width it covers, height of the path, z, metres
in vec3 position;
out vec3 vP;
out float vThrough;
void main() {
  vP = vec3(position.x * uPath.x, uPath.y, uPath.z + position.y * 0.3);
  vThrough = exp(-mistDepth(vP));
  gl_Position = uViewProj * vec4(vP, 1.0);
}
`;

const printFragment = /* glsl */ `${HEAD}
${NOISE}
uniform vec4 uPath;
uniform vec4 uStride;     // metres of a double step, how far into one we are, which one it is, and where he is: x from the carriage
uniform vec4 uStands;     // where in a stride the right foot stands and how far ahead of him it comes down; the same of the left
in vec3 vP;
in float vThrough;
out vec4 frag;

/** Heel and sole, 1 inside. */
float boot(vec2 q, float soft) {
  float sole = length((q - vec2(0.070, 0.0)) / vec2(0.108, 0.050)), heel = length((q + vec2(0.068, 0.0)) / vec2(0.055, 0.042));
  return max(smoothstep(1.0 + soft, 1.0 - soft, sole), smoothstep(1.0 + 1.7 * soft, 1.0 - 1.7 * soft, heel));
}

void main() {
  float dark = 0.0, rim = 0.0;
  float soft = 0.16 + 9.0 * fwidth(vP.x);
  for (int i = 0; i < 2; i++) {
    vec2 stand = i == 0 ? uStands.xy : uStands.zw;
    float u = vP.x + uStride.y - stand.x;
    float n = floor(u / uStride.x + 0.5);
    float x = u - n * uStride.x;
    // Only where he has been.
    if (vP.x - x > uStride.w + stand.y) continue;
    float own = hash(vec2(n + uStride.z, float(i) + 3.0)) - 0.5, side = i == 0 ? 1.0 : -1.0;
    vec2 q = vec2(x + 0.02 * own, vP.z - uPath.z - side * 0.10 - 0.02 * own);
    float turned = side * 0.16 + 0.2 * own;
    q = vec2(q.x + turned * q.y, q.y - turned * q.x);
    float in_ = boot(q, soft);
    // The snow gives way all round, most at the toe.
    rim = max(rim, boot((q - vec2(0.012, -0.030)) * 0.74, soft * 1.6) - in_);
    dark = max(dark, in_ * (0.86 + 0.28 * own));
  }
  float shade = min(0.95 * dark, 0.9) * vThrough;
  float light = 0.30 * max(0.0, rim) * vThrough;
  frag = vec4(vec3(0.20, 0.265, 0.285) * shade + vec3(0.90, 0.95, 0.93) * light, shade + light);
  if (frag.a < 0.004) discard;
}
`;

const TOP = 0.055;      // from the soles to where the ankle is counted, metres: what the snow sees of a foot

/** Everything of him: figure, lantern, its glow, and the snow under him. */
export function walker(stage: Stage, kit: Kit, walk: Walk): Thing[] {
  const { rings, feet, walk: [[stride, count, path] = []] = [] } = kit.things;
  if (!rings || !feet || !stride || !count || !path || !kit.flow) throw new Error('the walk has no steps');
  const frames: Part[] = Array.from({ length: count }, (_, i) => kit.part(`walk${String(i).padStart(2, '0')}`));
  const at = frames[0]!.geometry.getAttribute('position');
  const last = at.count - 1;
  const span = new Vector4(at.getX(0), at.getX(last), at.getY(last), at.getY(0));
  const u = stage.uniforms;
  const level = Math.min(...feet.flatMap(([, a, , b]) => [a!, b!])) - TOP;

  /** Which two pictures of the step are due, how far between them, and what that means for hand and feet. */
  const now = { a: 0, b: 1, t: 0, ring: new Vector3(), feet: new Vector4() };
  const tell = (): void => {
    const p = (((walk.x / stride) % 1) + 1) % 1 * count;
    now.a = Math.floor(p) % count;
    now.b = (now.a + 1) % count;
    now.t = p - Math.floor(p);
    const mix = (from: number[], to: number[], i: number): number => from[i]! + (to[i]! - from[i]!) * now.t;
    const [ra, rb, fa, fb] = [rings[now.a]!, rings[now.b]!, feet[now.a]!, feet[now.b]!];
    now.ring.set(mix(ra, rb, 0), mix(ra, rb, 1), -path - mix(ra, rb, 2));
    now.feet.set(mix(fa, fb, 0), mix(fa, fb, 1), mix(fa, fb, 2), mix(fa, fb, 3));
  };
  /** Where in a stride each foot stands, metres from its beginning, and how far ahead of him it comes down there. */
  const stands = [0, 2].map((i) => {
    const low = Math.min(...feet.map((f) => f[i + 1]!)) + 0.008;
    const at = feet.flatMap((f, k) => (f[i + 1]! < low ? [f[i]! + (k / count) * stride] : []));
    const mean = at.reduce((a, b) => a + b) / at.length;
    return [mean, mean - (i ? stride / 2 : 0)] as const;
  });
  const near = (f: Frame): boolean => Math.abs(walk.x - f.at) < f.half * path + 1.6;
  const field = new DataTexture(kit.flow.bytes, kit.flow.knots[0], kit.flow.knots[1] * count, RGFormat, UnsignedByteType);
  field.minFilter = field.magFilter = LinearFilter;
  field.unpackAlignment = 1;
  field.needsUpdate = true;

  const figure = blended(vertex, fragment, {
    ...stage.air(), tSheet: { value: null }, uSpan: { value: span }, uPut: { value: new Vector2(0, -path) }, uMix: { value: 0 },
    uDay: { value: [new Vector4(), new Vector4()] }, uLan: { value: [new Vector4(), new Vector4()] }, uFeet: { value: [new Vector4(), new Vector4()] }, uRise: { value: new Vector2() },
    uGain: { value: [new Vector3(), new Vector3()] }, tFlow: { value: field }, uFlow: { value: new Vector4(...kit.flow.knots, 0, kit.flow.most) },
  }, { FIELDS: count.toFixed(1) });
  const LAMP: Lamp & Glow = { at: [0, 0, 0], power: 0, colour: [1, 0.62, 0.27], cone: [0, 0, 0, -1], halo: 1.5, core: 0.05, size: [1.7, 1.7], shift: [0, 0] };
  const swing = (f: Frame): number => (f.calm ? 0 : 0.075 * Math.sin((walk.x / stride) * 2 * Math.PI + 0.6) + 0.02 * Math.sin(f.time * 1.3));

  const move = new Matrix4();
  const slide = new Matrix4();
  const lantern = new Piece(kit, kit.part('handlamp'), u, { key: path - 0.28, move, light: { lantern: [1.15, 1.1, 1.05] } });
  const first = rings[0]!;
  const hook = new Vector3(first[0]!, first[1]! + 0.035, -path - first[2]!);

  return [
    new Live(99.6, QUAD, blended(printVertex, printFragment, {
      ...stage.air(), uPath: { value: new Vector4(0, level, -path, 0) }, uStride: { value: new Vector4() }, uStands: { value: new Vector4(...stands[0]!, ...stands[1]!) },
    }), (f, _x, own) => {
      const half = f.half * path + 0.5;
      if (!(walk.x - f.at > -half)) return false;
      own.uPath!.value.x = half;
      const n = Math.floor(f.at / stride);
      own.uStride!.value.set(stride, f.at - n * stride, n, walk.x - f.at);
      return true;
    }),
    new Live(99.5, QUAD, blended(snowVertex, snowFragment, {
      ...stage.air(), uPlace: { value: new Vector3() }, uLamp: { value: new Vector3() }, uColour: { value: new Vector3(0.115, 0.066, 0.028) }, uStep: { value: new Vector4() },
    }), (f, _x, own) => {
      if (!near(f)) return false;
      tell();
      const x = walk.x - f.at;
      own.uPlace!.value.set(x, level, -path);
      own.uLamp!.value.set(x + now.ring.x, now.ring.y - 0.19, now.ring.z);
      own.uStep!.value.set(now.feet.x, Math.max(0, now.feet.y - level - TOP), now.feet.z, Math.max(0, now.feet.w - level - TOP));
      return true;
    }),
    new Live(path, QUAD, figure, (f, _x, own) => {
      if (!near(f)) return false;
      tell();
      const [a, b] = [frames[now.a]!, frames[now.b]!];
      own.tSheet!.value = kit.picture(a);
      if (!own.tSheet!.value) return false;
      [a, b].forEach((part, i) => {
        own.uDay!.value[i].set(...part.lights[0]!.at);
        own.uLan!.value[i].set(...part.lights[1]!.at);
      });
      own.uFeet!.value[0].fromArray(feet[now.a]!);
      own.uFeet!.value[1].fromArray(feet[now.b]!);
      own.uRise!.value.set(feet[now.a]![4]!, feet[now.b]![4]!);
      own.uMix!.value = now.t;
      own.uFlow!.value.z = now.a;
      own.uPut!.value.x = walk.x - f.at;
      const d = f.light.day;
      own.uGain!.value[0].set(d[0] * a.lights[0]!.top, d[1] * a.lights[0]!.top, d[2] * a.lights[0]!.top);
      own.uGain!.value[1].setScalar(a.lights[1]!.top);
      return true;
    }),
    {
      key: lantern.key, mesh: lantern.mesh,
      update: (f) => {
        if (!near(f)) return false;
        tell();
        turn(move, hook, swing(f));
        move.premultiply(slide.makeTranslation(now.ring.x - first[0]!, now.ring.y - first[1]!, now.ring.z - (-path - first[2]!)));
        return lantern.update(f, walk.x);
      },
      dispose: () => lantern.dispose(),
    },
    halo(stage, path - 0.35, LAMP, LAMP, (f, at_) => {
      if (!near(f)) return 0;
      tell();
      at_.set(walk.x - f.at + now.ring.x + 0.19 * swing(f), now.ring.y - 0.19, now.ring.z);
      return f.calm ? 1 : 1 + 0.05 * Math.sin(f.time * 7.3) * Math.sin(f.time * 2.9);
    }),
  ];
}
