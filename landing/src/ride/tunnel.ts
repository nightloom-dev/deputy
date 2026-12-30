/** The tunnel: a wall close to the glass, brick after brick in the light of our own windows, a lamp now and then. */
import { Vector3, Vector4 } from 'three';
import type { Air } from './air.ts';
import { QUAD, blended } from './gl.ts';
import { HEAD, NOISE } from './glsl.ts';
import { Live } from './piece.ts';
import type { Stage } from './stage.ts';
import { WALL, WING } from './walls.ts';

const vertex = /* glsl */ `${HEAD}
uniform mat4 uViewProj;
uniform vec4 uWall;        // from, to, how far we have come along it, how much of it one shutter takes
in vec3 position;
out vec2 vP;
void main() {
  float x = mix(max(uWall.x - ${WING}.0, -6.0), min(uWall.y + ${WING}.0, 6.0), position.x * 0.5 + 0.5);
  vP = vec2(x, mix(-0.4, 5.6, position.y * 0.5 + 0.5));
  gl_Position = uViewProj * vec4(vP, -${WALL}, 1.0);
}
`;

const fragment = /* glsl */ `${HEAD}
${NOISE}
uniform vec4 uWall;
uniform vec3 uMoonlight;
uniform float uLamp;
in vec2 vP;
out vec4 frag;

float over(float d, float px) { return smoothstep(-px, px, d); }
// Rough to the touch, without a grid in it.
float rough(vec2 p) {
  vec2 q = mat2(0.80, 0.60, -0.60, 0.80) * p, r = mat2(0.35, 0.94, -0.94, 0.35) * p;
  return vnoise(vec3(q * 9.0, 2.0)) * 0.34 + vnoise(vec3(r * 21.0, 4.0)) * 0.36 + vnoise(vec3(q * 47.0, 6.0)) * 0.30;
}
float each(float x, float step_) { return (fract(x / step_) - 0.5) * step_; }

// What is wide or fine in the wall is the same for every moment of the shutter: soot, streaks of water, grain.
struct Stuff { float soot, joints, lime, stain, grain; };
Stuff stuff(vec2 w, float smear) {
  float soot = vnoise(vec3(w * vec2(0.7, 1.1), 1.0)) * 0.6 + vnoise(vec3(w * vec2(2.3, 3.1), 5.0)) * 0.4;
  float joints = 0.16 + 0.44 * smoothstep(0.35, 0.75, vnoise(vec3(w * vec2(1.1, 4.3), 11.0)));
  float lime = 0.55 * smoothstep(0.60, 0.86, vnoise(vec3(w.x * 2.1, w.y * 0.22, 7.0)));
  float stain = 0.45 * smoothstep(0.45, 0.8, vnoise(vec3(w.x * 1.3 + 40.0, w.y * 0.15, 3.0)));
  // At speed the grain runs together into streaks.
  float still = smoothstep(0.16, 0.02, smear);
  float streaks = 0.5 + 0.55 * (vnoise(vec3(w.x * 1.6, w.y * 31.0, 6.0)) - 0.5);
  return Stuff(soot, joints, lime, stain, still > 0.0 ? mix(streaks, rough(w), still) : streaks);
}

/** What is fixed to the wall at w (metres along it, metres up): its colour, and the light of its own lamps. */
void lining(vec2 w, float px, float inside, Stuff t, out vec3 skin, out vec3 lit, out vec3 shine) {
  // Courses of brick, every fifth of headers; some bricks are burnt black. The wings are of dressed stone.
  float high = mix(0.215, 0.078, inside);
  float row = floor(w.y / high);
  float len = mix(mix(0.52, 0.40, step(0.5, hash(vec2(row, 3.0)))), mix(0.255, 0.128, step(3.5, mod(row, 5.0))), inside);
  float u = w.x / len + mod(row, 2.0) * 0.5 + 0.13 * hash(vec2(row, 9.0)) * (1.0 - inside);
  float own = hash(vec2(floor(u), row));
  float seam = max(over(abs(each(w.y, high)) - high * 0.5 + 0.0055, px), over(abs(fract(u) - 0.5) * len - len * 0.5 + 0.0055, px));
  skin = mix(vec3(0.118, 0.120, 0.114), mix(vec3(0.104, 0.072, 0.058), vec3(0.088, 0.080, 0.070), hash(vec2(row, floor(u) + 7.0))), inside);
  skin *= (0.62 + 0.6 * own) * (1.0 - 0.62 * step(0.88, own) * inside) * (0.62 + 0.76 * t.grain) * mix(1.0, 0.42 + 1.1 * t.soot, inside);
  // Soot lies in the joints here and has filled them there.
  skin *= 1.0 - t.joints * seam;
  // Water has come through here and there and left lime behind.
  skin = mix(skin, vec3(0.150, 0.146, 0.128) * (0.5 + 0.8 * t.grain), t.lime * inside);
  skin *= 1.0 - t.stain * inside;
  // A rib every four and a half metres.
  float rib = abs(each(w.x, 4.5)) - 0.27;
  skin *= 1.0 - inside * (0.62 * exp(-max(rib, 0.0) * 9.0) * step(0.0, rib) - 0.35 * smoothstep(-0.05, -0.005, rib) * step(rib, 0.0));
  // A place to step aside every eighteen, its edge whitewashed.
  float nx = each(w.x + 4.5, 18.0);
  float arch = length(vec2(nx, max(w.y - 1.96, 0.0))) - 0.52;
  skin = mix(skin, vec3(0.34, 0.335, 0.31) * (0.35 + 0.75 * t.grain), over(0.085 - arch, px) * over(arch, px) * inside);
  skin *= mix(1.0, 0.10 + 0.25 * smoothstep(0.25, -0.5, nx), over(-arch, px) * inside);
  // Cables sag between their hooks.
  float hook = each(w.x, 1.5) / 0.75;
  float wire = 0.0;
  for (int i = 0; i < 3; i++) {
    float n = float(i);
    float d = w.y - (2.735 - n * 0.074 - (0.030 + 0.017 * n) * (1.0 - hook * hook));
    float thick = i == 1 ? 0.018 : 0.0095;
    float c = over(thick - abs(d), px) * inside;
    skin *= 1.0 - 0.5 * smoothstep(0.045, 0.0, abs(d + 0.030)) * (1.0 - c) * inside;
    skin = mix(skin, vec3(0.020, 0.019, 0.018) + vec3(0.075, 0.070, 0.062) * smoothstep(-0.2, 0.8, d / thick), c);
    wire = max(wire, c);
  }
  float plate_ = max(abs(each(w.x + 0.75, 1.5)) - 0.022, abs(w.y - 2.66) - 0.13);
  skin = mix(skin, vec3(0.060, 0.056, 0.050), over(-plate_, px) * (1.0 - wire) * inside);
  // A caged lamp every nine metres.
  vec2 q = vec2(each(w.x + 2.25, 9.0), w.y - 2.94);
  float r2 = dot(q, q);
  lit = inside * vec3(1.0, 0.63, 0.31) * (0.060 / (r2 + 0.030) + 0.34 / (r2 + 1.4));
  float bulb = length(q * vec2(1.0, 0.80));
  float cage = over(abs(each(q.x, 0.036)) - 0.0145, px) * step(abs(q.x), 0.075) * step(abs(q.y), 0.085);
  shine = inside * vec3(1.0, 0.67, 0.35) * (7.0 * over(0.046 - bulb, px) * (1.0 - 0.7 * cage) + 0.030 / (r2 * 9.0 + 0.08));
}

void main() {
  float smear = uWall.w;
  float x = vP.x + uWall.z;
  // Outside, the wall comes up out of the bank and carries snow on its back.
  float off = max(uWall.x - vP.x, vP.x - uWall.y);
  float px = max(fwidth(vP.y), 0.0012);
  float lump = 0.090 * (vnoise(vec3(x * 1.7, 0.0, 4.0)) - 0.35) + 0.030 * vnoise(vec3(x * 6.1, 0.0, 8.0));
  float slope = pow(clamp(off / ${WING}.0, 0.0, 1.0), 0.8);
  float stone = off > 0.0 ? mix(5.8, 0.2, slope) : 9.0;
  float cap = 0.115 + lump;
  float cover = over(stone + cap - vP.y, px * 1.5);
  if (cover < 0.01) discard;

  // The eye's shutter stays open while all this goes by.
  vec3 skin = vec3(0.0), own = vec3(0.0), shine = vec3(0.0);
  float dither = hash(gl_FragCoord.xy), inside = 0.0;
  Stuff here = stuff(vec2(x, vP.y), smear);
  for (int i = 0; i < 5; i++) {
    vec3 s, l, e;
    float dx = smear * ((float(i) + dither) / 5.0 - 0.5);
    float out_ = max(uWall.x - vP.x - dx, vP.x + dx - uWall.y);
    lining(vec2(x + dx, vP.y), px, step(out_, 0.0), here, s, l, e);
    // The mouth: a pillar of pale blocks, then the dark.
    float quoin = 0.34 + 0.13 * step(0.5, fract(vP.y / 0.62));
    float block = abs(each(vP.y, 0.31));
    vec3 pale = vec3(0.158, 0.154, 0.142) * (0.55 + 0.45 * here.grain + 0.35 * hash(vec2(floor(vP.y / 0.31), 5.0))) * (1.0 - 0.6 * smoothstep(0.128, 0.150, block));
    s = mix(s, pale, over(out_, 0.004) * over(quoin - out_, 0.004));
    s *= 1.0 - 0.6 * exp(-max(out_ - quoin, 0.0) * 12.0) * step(quoin, out_);
    s *= 1.0 - 0.75 * exp(min(out_, 0.0) * 5.0) * step(out_, 0.0);
    inside += step(out_, 0.0);
    skin += s; own += s * l; shine += e;
  }
  skin /= 5.0; own /= 5.0; shine /= 5.0; inside /= 5.0;

  // Our windows on the wall: one warm pane beside the next, moving with us.
  float cell = 1.72;
  float n = abs(each(vP.x + cell * 0.5, cell));
  float pane = smoothstep(0.86, 0.46, n) * smoothstep(1.62, 2.02, vP.y) * smoothstep(3.40, 2.75, vP.y);
  vec3 c = skin * vec3(1.0, 0.70, 0.42) * (0.022 + 0.60 * pane) * uLamp + own + shine;

  if (inside < 1.0) {
    // Moonlight on the wing, its coping, and the snow along its top.
    float down = stone - vP.y;
    skin = mix(skin, vec3(0.20, 0.20, 0.19) * (0.7 + 0.5 * vnoise(vec3(x * 9.0, vP.y * 9.0, 6.0))), over(0.13 - down, px));
    skin *= 1.0 - 0.5 * smoothstep(0.05, 0.0, abs(down - 0.15));
    c += skin * uMoonlight * 1.5 * (1.0 - 0.75 * exp(-max(down, 0.0) * 14.0)) * (1.0 - inside);
    float soft = vnoise(vec3(x * 7.0, vP.y * 7.0, 3.0)) * 0.6 + vnoise(vec3(x * 23.0, vP.y * 23.0, 3.0)) * 0.4;
    float up = clamp((vP.y - stone) / cap, 0.0, 1.0);
    vec3 snow = uMoonlight * (0.16 + 0.62 * up * up + 0.22 * soft) + vec3(1.0, 0.70, 0.42) * 0.10 * pane * uLamp;
    c = mix(c, snow, over(vP.y - stone + 0.012 * soft, px * 1.5));
  }
  frag = vec4(c * cover, cover);
}
`;

/** `wall`: from, to (metres from the carriage) and the way along it; null outside. `air`: the hour outside, for the walls before the mouth. */
export function tunnel(stage: Stage, wall: () => { from: number; to: number; run: number } | null, air: () => Air): Live {
  const at = new Vector4();
  const sky = new Vector3();
  return new Live(1.9, QUAD, blended(vertex, fragment, {
    uViewProj: stage.uniforms.uViewProj!, uWall: { value: at }, uMoonlight: { value: sky }, uLamp: { value: 1 },
  }), (f) => {
    const w = wall();
    if (!w || w.from - WING > f.half * WALL + 0.3 || w.to + WING < -f.half * WALL - 0.3) return false;
    at.set(w.from, w.to, w.run, Math.abs(f.speed) / 110);
    const { cold, day, sun } = air();
    sky.set(0.076 * cold + 0.62 * day[0] + 0.05 * sun[0], 0.157 * cold + 0.62 * day[1] + 0.05 * sun[1], 0.200 * cold + 0.62 * day[2] + 0.05 * sun[2]);
    return true;
  });
}
