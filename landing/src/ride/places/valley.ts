/**
 * 07:12. The end of the ride: the valley at sunrise. One great old oak stands against the sun; behind it a farm by a frozen pond,
 * a church in the haze, hills. The snow before it is kept clean: in the end it becomes the paper of the report.
 */
import { BufferAttribute, BufferGeometry, Vector2, Vector3, Vector4 } from 'three';
import { type Air, type RGB, SUNRISE } from '../air.ts';
import { ramp } from '../cue.ts';
import { QUAD, blended } from '../gl.ts';
import { AIR, HEAD, NOISE } from '../glsl.ts';
import type { Kit } from '../load.ts';
import { type Frame, Live, Piece, type PieceOptions, type Thing } from '../piece.ts';
import type { Stage } from '../stage.ts';
import type { Spec } from '../world.ts';

/** Far to near. All of the valley lies before the rows of the country we come from (130 to 88), but behind a sky of its own: see `behind`. */
const SHEET = 87;
const KEYS: Record<string, number> = {
  far2: 86, far1: 85, vale: 84, church: 82, hedges: 80, poplars: 78, farm: 76, willows: 74, pole: 72,
  field: 60, afield: 60, bfield: 60.001, fence: 36.9, oakb: 36.4, oak: 34, oakf: 31.8, bushes: 30.1, grass: 30, abank: 7.53, bbank: 7.531,
};
/** The ground in passing; everything else was painted from the stop. */
const STRIPS = ['afield', 'abank', 'bfield', 'bbank'];
/** A belt of firs hides the valley. While it fills the window, one country goes and the other comes: metres from the mark. */
const CHANGE = [-53, -47] as const;
/** From here to here the first sun comes round the last fir. */
const DAZZLE = [-42, -31] as const;
/** Metres from the window at which the wood's trees stood for their pictures. */
const TREE = 14;
/** Where the oak stands: metres along the track, height of its foot, distance. */
const OAK = { x: 10, y: -0.5, d: 34 };
/** A phone sees less of the sky: the oak is smaller there, and the sun stands where the gap in its crown is then. */
const SMALL = { oak: 0.8, sun: [0.084, 0.060] as [number, number] };

/** The farm is one picture this far away: its smoke must come out of the same one. */
const FARM = 131;
const HONEY: RGB = [0.52, 0.40, 0.21];


// ---------- light in the air ----------
const veilVertex = /* glsl */ `${HEAD}
uniform mat4 uViewProj;
uniform vec3 uEye;
uniform vec2 uSun;
uniform float uReach;
in vec3 position;
out vec2 vQ;
void main() {
  vQ = position.xy * uReach;
  gl_Position = uViewProj * vec4(uEye + vec3(uSun + vQ, -1.0) * 30.0, 1.0);
}
`;
/** The sun shines through the crown: a glow over the boughs, and rays where there are gaps. They change as we pass and rest when we do. */
const veilFragment = /* glsl */ `${HEAD}
${NOISE}
uniform vec3 uColour;
uniform float uPower;
uniform float uTurn;
uniform float uTime;
uniform float uReach;
in vec2 vQ;
out vec4 frag;
void main() {
  float r = length(vQ);
  float a = atan(vQ.y, vQ.x);
  vec2 way = vec2(cos(a), sin(a));
  float n = vnoise(vec3(way * 5.0 + uTurn, 1.0 + uTime * 0.010)) * 0.60 + vnoise(vec3(way * 13.0 - uTurn * 1.7, 4.0 + uTime * 0.016)) * 0.40;
  float rays = smoothstep(0.40, 0.74, n);
  float edge = smoothstep(uReach, uReach * 0.35, r);
  float glow = 0.20 * exp(-r * 7.5) + 1.10 * exp(-r * 30.0) + 3.6 * exp(-r * 95.0);
  glow += rays * (0.36 * exp(-r * 5.6) + 0.34 * exp(-r * 15.0)) * smoothstep(0.010, 0.040, r);
  frag = vec4(uColour * glow * edge * uPower, 0.0);
}
`;

const bandVertex = /* glsl */ `${HEAD}
uniform mat4 uViewProj;
uniform vec4 uBand;       // x from the carriage, the ground there, distance, half width
uniform float uTall;      // metres in which it thins out
in vec3 position;
out vec2 vQ;
out vec3 vP;
void main() {
  vQ = vec2(position.x * uBand.w, mix(-0.9, 3.6, position.y * 0.5 + 0.5) * uTall);
  vP = vec3(uBand.x + vQ.x, uBand.y + vQ.y, -uBand.z);
  gl_Position = uViewProj * vec4(vP, 1.0);
}
`;
/** Mist that has stayed in a hollow: thickest on the ground, in tongues that hardly move. It takes the colour of the haze where it hangs: gold toward the sun, blue away from it. */
const bandFragment = /* glsl */ `${HEAD}
${AIR}
${NOISE}
uniform vec4 uBand;
uniform float uTall;
uniform float uTime;
uniform float uAmount;
uniform vec3 uTint;
in vec2 vQ;
in vec3 vP;
out vec4 frag;
void main() {
  float h = vQ.y / uTall;
  vec3 q = vec3(vQ.x * 0.030 - uTime * 0.008, h * 0.42 + uBand.z, uTime * 0.010);
  float n = fbm(q + 0.8 * vnoise(q * 1.7 + 5.0));
  float lift = 0.35 + 1.5 * smoothstep(0.30, 0.72, n);
  float a = exp(-max(h, 0.0) / lift * 1.6) * smoothstep(-0.9, 0.15, h) * smoothstep(3.5, 2.2, h) * smoothstep(0.18, 0.62, n) * smoothstep(1.0, 0.55, abs(vQ.x / uBand.w));
  a *= uAmount;
  vec3 c = mistColour(normalize(vP - uEye)) * uTint;
  frag = vec4(c * a, a);
}
`;

/** Smoke of a cold morning: it goes up straight as a pole till it meets the warmer air, and there it lies down and drifts. */
const plumeVertex = /* glsl */ `${HEAD}
uniform mat4 uViewProj;
uniform vec3 uFoot;
uniform vec4 uBox;        // left, foot, width, height of the picture, metres from the chimney
in vec3 position;
out vec2 vQ;
out vec3 vP;
void main() {
  vQ = uBox.xy + (position.xy * 0.5 + 0.5) * uBox.zw;
  vP = uFoot + vec3(-vQ.x, vQ.y, 0.0);     // the air up there moves to the left
  gl_Position = uViewProj * vec4(vP, 1.0);
}
`;
const plumeFragment = /* glsl */ `${HEAD}
${AIR}
${NOISE}
uniform vec4 uBox;
uniform vec2 uPath;       // how high it goes before it bends, how wide the bend is
uniform float uSeed;
uniform float uTime;
uniform vec3 uCold;
uniform vec3 uGold;
in vec2 vQ;
in vec3 vP;
out vec4 frag;
void main() {
  float H = uPath.x, R = uPath.y;
  float sway = (vnoise(vec3(vQ.y * 0.22 - uTime * 0.10, 3.0 + uSeed, 1.0)) - 0.5) * 0.9 * smoothstep(0.0, 6.0, vQ.y);
  float x = vQ.x - sway * step(vQ.y, H + R) - 0.010 * vQ.y * vQ.y;
  float s, d;
  if (vQ.y < H) { s = vQ.y; d = x; }
  else if (x < R) { vec2 p = vec2(R - x, vQ.y - H); s = H + R * atan(p.y, max(p.x, 1e-3)); d = R - length(p); }
  else { s = H + R * 1.5708 + x - R; d = H + R - vQ.y - 0.25 * sin(x * 0.16 + 1.0); }
  if (s < 0.0) discard;
  float w = 0.26 + 0.085 * s;
  w = min(w, 1.05 + 0.012 * s);
  float f = d / w;
  if (abs(f) > 1.9) discard;
  float k = 1.0 / (0.55 + 0.055 * s);
  vec3 q = vec3(d * 1.15 * k + uSeed, s * 0.62 * k - uTime * 0.30, uTime * 0.045 + uSeed);
  q += 0.6 * vec3(vnoise(q * 1.2 + 4.0), vnoise(q * 1.2 + 9.0), 0.0);
  float n = fbm(q);
  float body = mix(0.95, 0.56, smoothstep(0.0, 7.0, s)) + (n - 0.48) * 1.9 - 0.62 * f * f;
  float a = smoothstep(0.05, 0.85, body) * smoothstep(0.0, 0.25, s) * mix(0.92, 0.0, smoothstep(3.0, uBox.x + uBox.z + H, s));
  float side = clamp(0.5 - 0.42 * f + (n - fbm(q + vec3(0.35, 0.2, 0.0))) * 2.2, 0.0, 1.0);     // the sun stands to its right
  vec3 c = throughMist(mix(uCold, uGold, side * side), vP);
  frag = vec4(c * a, a);
}
`;

// ---------- rooks ----------
const rookVertex = /* glsl */ `${HEAD}
uniform mat4 uViewProj;
uniform vec3 uAt;
in vec3 position;
out vec2 vQ;
void main() {
  vQ = position.xy * 0.62;
  gl_Position = uViewProj * vec4(uAt + vec3(vQ, 0.0), 1.0);
}
`;
/** Tail, back, head, beak; two wings of two bones. Each part is a line that gets thinner, so the edges stay clean at any size. */
const rookFragment = /* glsl */ `${HEAD}
${AIR}
uniform vec3 uBone[10];     // right, up, half thickness, metres from the middle of the bird
uniform vec3 uAt;
uniform float uShow;
in vec2 vQ;
out vec4 frag;
float bone(vec3 a, vec3 b) {
  vec2 e = b.xy - a.xy;
  float k = clamp(dot(vQ - a.xy, e) / max(dot(e, e), 1e-6), 0.0, 1.0);
  return length(vQ - a.xy - e * k) - mix(a.z, b.z, k);
}
void main() {
  float d = min(bone(uBone[0], uBone[1]), min(bone(uBone[1], uBone[2]), bone(uBone[2], uBone[3])));
  for (int s = 4; s < 10; s += 3) d = min(d, min(bone(uBone[s], uBone[s + 1]), bone(uBone[s + 1], uBone[s + 2])));
  float px = length(vec2(dFdx(vQ.x), dFdy(vQ.y)));
  float a = clamp(0.5 - d / px, 0.0, 1.0) * uShow;
  if (a < 0.003) discard;
  frag = vec4(throughMist(vec3(0.045, 0.050, 0.058), uAt) * a, a);
}
`;

/** The bones of a rook that flies along `way`, leans by `lean` and has its wings at `beat` (-1 down, 1 up). */
function pose(bones: Vector3[], at: Vector3, way: Vector3, lean: number, beat: number): void {
  const F = way.clone().normalize();
  const R0 = new Vector3().crossVectors(F, UP).normalize();
  const U0 = new Vector3().crossVectors(R0, F);
  const R = R0.clone().multiplyScalar(Math.cos(lean)).addScaledVector(U0, Math.sin(lean));
  const U = U0.multiplyScalar(Math.cos(lean)).addScaledVector(R0, -Math.sin(lean));
  const see = new Vector3(at.x, at.y - 2.5, at.z).normalize();
  const put = (i: number, p: Vector3, r: number): void => { bones[i]!.set(p.x, p.y, r); };
  const along = (f: number, u: number): Vector3 => new Vector3().addScaledVector(F, f).addScaledVector(U, u);
  put(0, along(-0.21, 0), 0.040); put(1, along(-0.02, 0), 0.062); put(2, along(0.14, 0.02), 0.044); put(3, along(0.235, 0), 0.006);
  [-1, 1].forEach((s, n) => {
    const joint = (from: Vector3, long: number, angle: number, back: number): Vector3 => from.clone().addScaledVector(R, s * long * Math.cos(angle)).addScaledVector(U, long * Math.sin(angle)).addScaledVector(F, back);
    // How much of the wing's face we see makes it thick or thin.
    const broad = (a: Vector3, b: Vector3, angle: number, chord: number): number => {
      const face = U.clone().multiplyScalar(Math.cos(angle)).addScaledVector(R, -s * Math.sin(angle));
      const long = a.distanceTo(b);
      const seen = Math.max(0.25 * long, Math.hypot(b.x - a.x, b.y - a.y));
      return Math.min(chord, Math.max(0.020, chord * Math.abs(face.dot(see)) * long / seen)) / 2;
    };
    const [inner, outer] = [0.12 + 0.62 * beat, 0.95 * beat - 0.10];
    const a = along(0.05, 0.03).addScaledVector(R, s * 0.05);
    const b = joint(a, 0.24, inner, 0.05);
    const c = joint(b, 0.27, outer, -0.10);
    put(4 + n * 3, a, broad(a, b, inner, 0.20)); put(5 + n * 3, b, broad(b, c, outer, 0.19)); put(6 + n * 3, c, 0.010);
  });
}
const UP = new Vector3(0, 1, 0);

/** The way of a rook, seen from the stop: tangents to the right and up, and metres away. From the crown, round in front of the light, down over the farm. */
const WAY: [number, number, number][] = [[0.150, 0.252, 34], [0.082, 0.236, 36], [0.046, 0.180, 44], [0.050, 0.112, 60], [0.092, 0.058, 84], [0.128, 0.020, 118], [0.104, -0.006, 160], [0.052, -0.014, 215]];

/** They fly as long as the train is this near its stop, metres: from the one distance to the other they get lost in the haze. */
const FLOWN = [5, 9] as const;

/** One rook leaves the oak and is gone in the haze; after a while another does. */
function rook(stage: Stage, key: number, shift: [number, number], every: number, first: number): Live {
  const [at, was, way] = [new Vector3(), new Vector3(), new Vector3()];
  const bones = Array.from({ length: 10 }, () => new Vector3());
  const point = (t: number, k: 0 | 1 | 2): number => {
    const s = Math.min(WAY.length - 1.001, Math.max(0, t * (WAY.length - 1)));
    const i = Math.floor(s);
    const u = s - i;
    const p = (j: number): number => WAY[Math.min(WAY.length - 1, Math.max(0, j))]![k];
    return 0.5 * (2 * p(i) + (p(i + 1) - p(i - 1)) * u + (2 * p(i - 1) - 5 * p(i) + 4 * p(i + 1) - p(i + 2)) * u * u + (3 * p(i) - p(i - 1) - 3 * p(i + 1) + p(i + 2)) * u * u * u);
  };
  const place = (to: Vector3, s: number): Vector3 => {
    const d = point(s, 2);
    return to.set((point(s, 0) + shift[0]) * d, 2.5 + (point(s, 1) + shift[1]) * d, -d);
  };
  return new Live(key, QUAD, blended(rookVertex, rookFragment, { ...stage.air(), uAt: { value: at }, uBone: { value: bones }, uShow: { value: 1 } }), (f, x, u) => {
    // A still picture has them on the wing.
    const long = 21;
    const t = f.calm ? 4.4 + first * 0.45 : (f.time + every - first) % every;
    const near = ramp(FLOWN[1], FLOWN[0], Math.abs(x));
    if (t > long || near <= 0) return false;
    const s = t / long;
    place(was, s - 0.012);
    place(at, s + 0.012);
    way.subVectors(at, was);
    const turn = way.x / way.length();
    place(was, s - 0.05); place(at, s - 0.026);
    const lean = Math.max(-0.7, Math.min(0.7, 2.2 * (turn - at.sub(was).normalize().x)));
    // A few strokes, then it glides.
    const glide = Math.max(0, Math.sin(t * 0.85 + first * 1.7)) ** 2;
    const beat = f.calm ? 0.55 : Math.sin(t * 16.5 + first) * (1 - 0.88 * glide) + 0.24 * glide;
    place(at, s);
    pose(bones, at, way, lean, beat);
    at.x += x;
    at.y += 0.10 * Math.sin(t * 1.3 + first) - 0.030 * beat;
    u.uShow!.value = Math.min(1, t * 2) * Math.min(1, (long - t) / 5) * near;
    return Math.abs(at.x) < f.half * -at.z + 2;
  });
}

/** A picture of the valley far back: not there before the firs have hidden the change. */
class Back extends Piece {
  override update(f: Frame, mark: number): boolean {
    this.shown = ramp(CHANGE[0], CHANGE[1], f.at - mark);
    return super.update(f, mark);
  }
}

// ---------- wires, and who sits on them ----------
const wireVertex = /* glsl */ `${HEAD}
${AIR}
uniform mat4 uViewProj;
uniform vec2 uView;
uniform float uPixel;
uniform float uScale;
uniform float uX;
uniform vec3 uFrost;
in vec3 position;
in vec3 aNext;            // a little farther along the same wire
in vec2 aSide;            // which side of it, half its thickness in metres
out float vSide;
out float vWide;
out vec3 vColour;
void main() {
  vec3 p = position + vec3(uX, 0.0, 0.0);
  vec4 c = uViewProj * vec4(p, 1.0), e = uViewProj * vec4(aNext + vec3(uX, 0.0, 0.0), 1.0);
  vec2 way = normalize((e.xy / e.w - c.xy / c.w) * uView);
  // Three real pixels wide and soft at both sides: it never breaks up, however thin it is.
  vSide = aSide.x * 1.5;
  c.xy += vec2(-way.y, way.x) * vSide * uScale / uPixel * 2.0 / uView * c.w;
  vWide = clamp(aSide.y * 1236.0 * uPixel / -p.z, 0.18, 1.0);
  vColour = throughMist(uFrost, p);
  gl_Position = c;
}
`;
const wireFragment = /* glsl */ `${HEAD}
uniform float uShow;
in float vSide;
in float vWide;
in vec3 vColour;
out vec4 frag;
void main() {
  float a = clamp(vWide + 0.5 - abs(vSide), 0.0, 1.0) * min(1.0, vWide * 2.0) * uShow;
  if (a < 0.004) discard;
  frag = vec4(vColour * a, a);
}
`;

/** Telegraph wires that come toward us from the farm. One picture of them would not hold as we pass. */
function wires(stage: Stage, key: number, list: number[][]): Live {
  const [at, next, side, faces]: [number[], number[], number[], number[]] = [[], [], [], []];
  const KNOTS = 14;
  for (const [x0, y0, d0, x1, y1, d1, sag, half] of list) {
    const p = (t: number): [number, number, number] => [x0! + (x1! - x0!) * t, y0! + (y1! - y0!) * t - sag! * 4 * t * (1 - t), -(d0! + (d1! - d0!) * t)];
    for (let k = 0; k <= KNOTS; k++) {
      const i = at.length / 3;
      const t = k / KNOTS;
      for (const s of [-1, 1]) { at.push(...p(t)); next.push(...p(t + 0.02)); side.push(s, half!); }
      if (k < KNOTS) faces.push(i, i + 1, i + 2, i + 2, i + 1, i + 3);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(at), 3));
  g.setAttribute('aNext', new BufferAttribute(new Float32Array(next), 3));
  g.setAttribute('aSide', new BufferAttribute(new Float32Array(side), 2));
  g.setIndex(faces);
  const { uView, uPixel, uScale } = stage.uniforms;
  const frost = new Vector3();
  return new Live(key, g, blended(wireVertex, wireFragment, { ...stage.air(), uView: uView!, uPixel: uPixel!, uScale: uScale!, uX: { value: 0 }, uFrost: { value: frost }, uShow: { value: 0 } }), (f, x, u) => {
    const { day, sun } = f.light;
    frost.set(0.70 * day[0] + 0.14 * sun[0], 0.78 * day[1] + 0.165 * sun[1], 0.86 * day[2] + 0.185 * sun[2]);
    u.uX!.value = x;
    u.uShow!.value = ramp(CHANGE[0], CHANGE[1], -x);
    return -x > CHANGE[0];
  });
}

const sitterVertex = /* glsl */ `${HEAD}
uniform mat4 uViewProj;
uniform float uX;
in vec3 position;         // where its feet are
in vec4 aBird;            // forward and up, in its own metres; which way it looks; its number
out vec2 vQ;
out vec3 vP;
flat out float vWho;
void main() {
  vQ = aBird.xy;
  vWho = aBird.w;
  vP = position + vec3(uX + vQ.x * aBird.z * 1.15, vQ.y * 1.15, 0.0);
  gl_Position = uViewProj * vec4(vP, 1.0);
}
`;
/** Sits and thinks; once in a while it turns its head. */
const sitterFragment = /* glsl */ `${HEAD}
${AIR}
${NOISE}
uniform float uTime;
uniform float uShow;
in vec2 vQ;
in vec3 vP;
flat in float vWho;
out vec4 frag;
float bone(vec2 q, vec3 a, vec3 b) {
  vec2 e = b.xy - a.xy;
  float k = clamp(dot(q - a.xy, e) / dot(e, e), 0.0, 1.0);
  return length(q - a.xy - e * k) - mix(a.z, b.z, k);
}
void main() {
  float d = min(bone(vQ, vec3(-0.38, 0.015, 0.018), vec3(-0.20, 0.085, 0.030)), bone(vQ, vec3(-0.24, 0.075, 0.018), vec3(-0.03, 0.150, 0.082)));
  d = min(d, min(bone(vQ, vec3(-0.03, 0.150, 0.082), vec3(0.06, 0.215, 0.084)), bone(vQ, vec3(0.06, 0.215, 0.084), vec3(0.108, 0.295, 0.050))));
  d = min(d, bone(vQ, vec3(0.0, 0.10, 0.013), vec3(0.01, 0.0, 0.010)));
  float mood = vnoise(vec3(uTime * 0.21 + vWho * 7.3, vWho * 3.1, 0.5));
  float turn = mix(1.0, -0.62, smoothstep(0.56, 0.60, mood)), nod = 0.30 * (smoothstep(0.40, 0.36, mood) - 0.35);
  vec2 h = vQ - vec2(0.112, 0.310);
  h.x /= abs(turn) < 0.25 ? 0.25 * (turn < 0.0 ? -1.0 : 1.0) : turn;
  h = mat2(cos(nod), sin(nod), -sin(nod), cos(nod)) * h;
  float head = min(bone(h, vec3(0.0, 0.0, 0.046), vec3(0.045, 0.036, 0.040)), bone(h, vec3(0.055, 0.036, 0.022), vec3(0.133, 0.010, 0.004)));
  d = min(d, head * min(1.0, abs(turn) + 0.2));
  float px = length(vec2(dFdx(vQ.x), dFdy(vQ.y)));
  float a = clamp(0.5 - d / px, 0.0, 1.0) * uShow;
  if (a < 0.003) discard;
  frag = vec4(throughMist(vec3(0.095, 0.085, 0.078), vP) * a, a);
}
`;

function sitting(stage: Stage, key: number, list: number[][]): Live {
  const [at, bird, faces]: [number[], number[], number[]] = [[], [], []];
  list.forEach(([x, y, d, look], i) => {
    for (const [f, h] of [[-0.44, -0.04], [0.32, -0.04], [-0.44, 0.46], [0.32, 0.46]]) { at.push(x!, y!, -d!); bird.push(f!, h!, look!, i + 1); }
    faces.push(4 * i, 4 * i + 1, 4 * i + 2, 4 * i + 2, 4 * i + 1, 4 * i + 3);
  });
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(at), 3));
  g.setAttribute('aBird', new BufferAttribute(new Float32Array(bird), 4));
  g.setIndex(faces);
  return new Live(key, g, blended(sitterVertex, sitterFragment, { ...stage.air(), uX: { value: 0 }, uShow: { value: 0 } }), (_f, x, u) => {
    u.uX!.value = x;
    u.uShow!.value = ramp(CHANGE[0], CHANGE[1], -x);
    return -x > CHANGE[0];
  });
}

/** `trees`: the wood's kit, for the belt of firs. `stop`: where the train stands, metres from the picture's place; other than 0 on phones. */
export function valley(stage: Stage, kit: Kit, trees: Kit, stop: number): Spec {
  const phone = stop !== 0;
  // On a phone the card stands right under the pane, with its back to the light: there our lamp helps it a little longer.
  const air: Air = phone ? { ...SUNRISE, sunAt: SMALL.sun, toward: [...SMALL.sun, -1], lamp: 0.55, window: [34, 41, 37] } : SUNRISE;
  return {
    name: 'valley', left: 64, right: 26, air, early: 22, country: 'valley',
    ready: () => kit.has(['stop', 'go']) && trees.has(['go']),
    build(): Thing[] {
      const things: Thing[] = [];
      for (const [name, part] of kit.parts) {
        const key = KEYS[name];
        if (key === undefined) continue;
        const strip = STRIPS.includes(name);
        const o: PieceOptions = { key, role: strip ? 'strip' : name === 'field' ? 'shot' : 'both' };
        if (name === 'field' || name.endsWith('bank')) o.glint = true;
        // Lamps behind panes in daylight: honey, not white.
        if (name === 'farm' || name === 'church') o.light = { warm: () => HONEY };
        if (name.startsWith('oak')) {
          Object.assign(o, { sway: 0.00004, foot: 4, phase: key });
          if (phone) { const k = SMALL.oak; Object.assign(o, { scale: k, x: OAK.x * (1 - k), y: OAK.y * (1 - k), z: -OAK.d * (1 - k) }); }
        }
        const piece = key > 60.5 ? new Back(kit, part, stage.uniforms, o) : new Piece(kit, part, stage.uniforms, o);
        piece.stop = stop;
        things.push(piece);
      }
      // The wood's trees were painted by the moon: its picture serves the morning as well, in the colours of the sky.
      const dim = (f: Frame): RGB => { const { day, sun } = f.light; return [day[0] * 4.0 + sun[0] * 0.10, day[1] * 2.5 + sun[1] * 0.10, day[2] * 2.0 + sun[2] * 0.10]; };
      (kit.things.firs ?? []).forEach(([kind, x, d, y, k], i) => things.push(new Piece(trees, trees.part(`tree${kind}`), stage.uniforms, {
        key: d! + i * 1e-3, x: x!, y: y!, z: TREE * k! - d!, scale: k!, sway: 0.00016 / k!, phase: x! * 2.4 + d!, light: { cold: dim },
      })));
      things.push(
        stage.sheet(SHEET, (_f, x) => ramp(CHANGE[0], CHANGE[1], -x)),
        band(stage, 83, 30, -10.6, 316, 190, 4.6, 0.72), band(stage, 79, -20, -11.6, 222, 140, 3.4, 0.62), band(stage, 77, 0, -11.8, 158, 90, 2.4, 0.60), band(stage, 73.5, -14, -12.1, 121, 60, 1.5, 0.52),
        wires(stage, 71.9, kit.things.wires ?? []), sitting(stage, 71.8, kit.things.sitting ?? []),
        plume(stage, 75.5, [-5.16, -2.92, FARM], [9.5, 2.6], [-3, 0, 46, 15]),
        plume(stage, 81.5, [-21.8, -4.56, 322], [11, 3], [-3, 0, 52, 17]), plume(stage, 81.4, [23.7, -4.83, 338], [8, 2.6], [-3, 0, 40, 14]),
        rook(stage, 33, [0, 0], 47, 3), rook(stage, 33.1, [0.012, 0.016], 47, 4.7), rook(stage, 33.2, [-0.006, -0.018], 47, 8.2),
        veil(stage, 8),
      );
      return things;
    },
  };
}

/** x and half width of a sheet of mist, the ground under it, its distance, the metres in which it thins out. */
function band(stage: Stage, key: number, x: number, y: number, d: number, half: number, tall: number, amount: number): Live {
  const at = new Vector4(0, y, d, half);
  return new Live(key, QUAD, blended(bandVertex, bandFragment, { ...stage.air(), uBand: { value: at }, uTall: { value: tall }, uAmount: { value: amount }, uTint: { value: new Vector3(1.16, 1.14, 1.12) } }), (f, mark, u) => {
    at.x = mark + x;
    u.uAmount!.value = amount * ramp(CHANGE[0], CHANGE[1], -mark);
    return -mark > CHANGE[0] && Math.abs(at.x) - half < f.half * d;
  });
}

function plume(stage: Stage, key: number, foot: [number, number, number], path: [number, number], box: [number, number, number, number]): Live {
  const at = new Vector3();
  return new Live(key, QUAD, blended(plumeVertex, plumeFragment, {
    ...stage.air(), uFoot: { value: at }, uBox: { value: new Vector4(...box) }, uPath: { value: new Vector2(...path) }, uSeed: { value: foot[0] }, uCold: { value: new Vector3(1.05, 1.16, 1.24) }, uGold: { value: new Vector3(3.4, 2.5, 1.55) },
  }), (f, mark) => {
    at.set(mark + foot[0], foot[1], -foot[2]);
    return -mark > CHANGE[1] && at.x - box[0] > -f.half * foot[2] && at.x - box[0] - box[2] < f.half * foot[2];
  });
}

function veil(stage: Stage, key: number): Live {
  const reach = 0.46;
  return new Live(key, QUAD, blended(veilVertex, veilFragment, {
    ...stage.air(), uSun: { value: stage.sunAt }, uReach: { value: reach }, uColour: { value: new Vector3(1.0, 0.66, 0.34) }, uPower: { value: 1 }, uTurn: { value: 0 },
  }), (_f: Frame, x, u) => {
    // The gaps in the crown go past the sun as we roll by it: the rays turn, and rest when we do.
    u.uTurn!.value = x * 0.055;
    const power = ramp(DAZZLE[0], DAZZLE[1], -x) * (x > -40 ? 1 : 0);
    u.uPower!.value = 0.95 * power;
    return power > 0.004;
  });
}
