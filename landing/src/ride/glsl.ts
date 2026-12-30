/** Shared shader text. World in the browser: x along the track, y up, -z away from the train. */

export const LAMPS = 7;

export const HEAD = /* glsl */ `
precision highp float;
precision highp int;
`;

/** Light that hangs in the air, and what the mist takes away. */
export const AIR = /* glsl */ `
uniform vec3 uEye;
uniform vec3 uFog;        // colour of the mist under the sky
uniform vec3 uFogMoon;    // and toward the moon
uniform vec3 uFogDensity; // near the line, scale height, further on
uniform float uOdo;        // how far we have come, metres: what drifts in the air belongs to the country, not to us
uniform vec3 uMoonDir;    // from the ground to the moon

float mistDepth(vec3 p) {
  vec3 d = p - uEye;
  float len = length(d);
  float h = uFogDensity.y;
  float a = exp(-max(uEye.y, 0.0) / h);
  float b = exp(-max(p.y, -16.0) / h);          // a valley lies lower than the line
  float k = abs(d.y) < 0.02 ? a : h * (a - b) / d.y;
  // Thin over the platform; beyond the fence it stands in the clearing like milk.
  return (uFogDensity.x * len + uFogDensity.z * max(len - 16.0, 0.0)) * k;
}

vec3 mistColour(vec3 dir) {
  float m = max(dot(dir, uMoonDir), 0.0);
  return uFog + uFogMoon * (pow(m, 8.0) * 0.8 + pow(m, 40.0));
}

vec3 throughMist(vec3 c, vec3 p) {
  float t = exp(-mistDepth(p));
  return c * t + mistColour(normalize(p - uEye)) * (1.0 - t);
}
`;

/** Speckle for single grains, and smooth noise out of a small box that repeats: one look-up in place of eight hashes. */
export const NOISE = /* glsl */ `
precision highp sampler3D;
uniform sampler3D tNoise;
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vnoise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  return textureLod(tNoise, (i + f * f * (3.0 - 2.0 * f) + 0.5) / 32.0, 0.0).r;
}
float fbm(vec3 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
`;

/** Layer textures hold light in a gamma that spends its bits on the dark. */
export const DECODE = /* glsl */ `
vec3 light(vec3 e, float top) { return top * e * e * sqrt(e); }
`;

/**
 * A layer of the country. Everything outside is measured from the carriage: x along the track, y up from the rails, -z away.
 * The picture was taken from the stop (shot) or by a camera sliding along the track (strip); aLie holds where a point lies
 * on it, times what makes that straight again after perspective.
 */
export const pieceVertex = /* glsl */ `${HEAD}
${AIR}
uniform mat4 uViewProj;
uniform vec4 uPut;       // where the piece stands now: x from the carriage, y, z, and how big
uniform vec4 uSway;      // foot height, amount, time, how far a breath lifts the shoulders
#ifdef MOVE
uniform mat4 uMove;
#endif
#ifdef LEGS
uniform float uLegs;     // how much higher the ground is here than in the picture
#endif
in vec3 position;        // metres from the piece's own mark
in vec4 aLie;
out vec4 vLie;
out vec3 vOwn;
out vec3 vP;
out vec4 vMist;          // light the air adds, share that comes through
void main() {
  vec3 p = position;
  float up = max(p.y - uSway.x, 0.0);
  p.x += uSway.y * up * up * (sin(uSway.z * 0.9) + 0.35 * sin(uSway.z * 2.3 + 1.0));
  p.y += uSway.w * smoothstep(0.7, 1.35, up);
  #ifdef LEGS
  p.y += uLegs * (1.0 - smoothstep(0.0, 0.9, up));
  #endif
  #ifdef MOVE
  p = (uMove * vec4(p, 1.0)).xyz;
  #endif
  vOwn = p;
  p = p * uPut.w + uPut.xyz;
  vLie = aLie;
  vP = p;
  float through = exp(-mistDepth(p));
  vMist = vec4(mistColour(normalize(p - uEye)) * (1.0 - through), through);
  gl_Position = uViewProj * vec4(p, 1.0);
  gl_Position.z = 0.0;     // hills lie farther than any far plane
}
`;

export const pieceFragment = /* glsl */ `${HEAD}
uniform vec3 uEye;
${NOISE}
${DECODE}
uniform sampler2D tSheet;
uniform vec4 uAt[LIGHTS];    // where each light's picture lies on the sheet
uniform vec3 uGain[LIGHTS];  // brightest value kept in it, times the colour and strength of that light now
uniform float uShow;         // how much of the piece is here at all
uniform float uSmear;        // how far it moves while the shutter is open, shares of the picture's width
#ifdef WORDS
uniform sampler2D tWords;
uniform vec4 uFace;          // board face on the piece: x0, y0, width, height
#endif
#ifdef EDGES
uniform vec4 uEdges;         // shares of the width where the piece fades in and out: 0..x, y..1 ; z: from this distance on
#endif
#ifdef KEEP
uniform vec4 uKeep;          // from, to, softness: its country, metres from the carriage
#endif
#ifdef GAP
uniform vec4 uGap;           // the same for where it is left out
#endif
#ifdef SINK
uniform vec2 uSink;          // it comes out of the mist on the ground between these two heights
#endif
#ifdef FLIP
uniform sampler2D tNext;     // the next picture of the same thing, in the same frame
uniform vec4 uNext[LIGHTS];
uniform vec3 uThen[LIGHTS];
uniform float uMix;          // how far it is between the two
#ifdef BONES
uniform vec4 uFrame;         // that frame, pixels of the view from the stop: x, y, width, height
uniform vec4 uNow[BONES];    // upper arms and forearms, from and to: where they are now, and where they were in either picture
uniform vec4 uWas[BONES];
uniform vec4 uWill[BONES];
#endif
#endif
uniform float uGlint;
uniform float uTime;
#if defined(SPARK) || defined(PATH)
uniform vec3 uMoonDir;       // where the brightest light stands
#endif
#ifdef PATH
uniform float uOdo;          // how far we have come
#endif
uniform float uOpen;         // how far the light of our lamp on the wall goes out over the land here
uniform vec2 uSpill;         // how much of our light reaches the piece beside the panes, and how much of that lamp's
in vec4 vLie;
in vec3 vOwn;
in vec3 vP;
in vec4 vMist;
out vec4 frag;

// Warm panes of our own carriage on the snow: one per window, soft at the edges.
// Straight line from a lamp in there (its height, how far behind the glass, how wide its light is) to the snow, through the glass.
float thrown(vec3 p, vec3 lamp) {
  float t = lamp.y / (lamp.y - 1.1 - p.z);
  float y = mix(lamp.x, p.y, t);
  float cell = 1.72;
  float n = abs(fract(p.x * t / cell + 0.5) - 0.5) * cell;
  float s = 0.018 + lamp.z * (1.0 - t);
  return smoothstep(0.60 + s, 0.60 - s, n) * smoothstep(2.12 - s, 2.12 + s, y) * smoothstep(2.84 + s, 2.84 - s, y);
}
// The lamp in the ceiling lights the bank.
float panes(vec3 p) { return thrown(p, vec3(3.55, 1.8, 0.05)); }
// The little one on the wall is lower: its light goes out over the land.
float wash(vec3 p) { return thrown(p, vec3(2.92, 2.9, 0.12)); }

#ifdef PATH
// The picture holds the shine of the ice as if the moon stood behind every column of it. Here it is let through only where the moon does.
float path(vec3 p) {
  float d = max(uEye.z - p.z, 1.0);
  vec2 moon = uMoonDir.xy / -uMoonDir.z;
  // How far the ice would have to lean aside to throw the light at us.
  float k = 1.0 / (moon.y + (uEye.y - p.y) / d);
  float lean = ((p.x - uEye.x) / d - moon.x) * k;
  // Wind has left the ice uneven: the edge of the path is ragged, and it breaks up toward its sides.
  vec2 g = vOwn.xz;
  float wave = vnoise(vec3(g * vec2(0.42, 0.20), 3.0)) - 0.5 + 0.6 * (vnoise(vec3(g * vec2(1.7, 0.7), 9.0)) - 0.5);
  float off = lean + 0.13 * wave;
  float all = exp(-off * off / 0.013) + 0.16 * exp(-off * off / 0.16);
  // Single crystals beside it: each leans its own way and flares up as we go by. Seen from here each is as high as it is wide, at any distance.
  float size = 0.026 * exp2(ceil(log2(max(d, 9.0) / 9.0)));
  vec2 cell = vec2(vP.x + uOdo, log(d) * (uEye.y - p.y)) / size;
  vec2 id = floor(cell);
  float own = (hash(id + 3.0) - 0.5) * 1.1;
  float hit = smoothstep(0.045, 0.004, abs(lean - own)) * step(0.86, hash(id + 11.0)) * smoothstep(0.42, 0.10, length(fract(cell) - 0.5));
  return all + 2.4 * hit * exp(-lean * lean * 5.0);
}
#endif

#ifdef BONES
/** Where this point was when a picture was taken: what lies along an arm goes with the arm, what is far from it stays. */
vec2 taken(vec2 p, vec4 was[BONES]) {
  vec2 way = vec2(0.0);
  float all = 2.5e-6;        // as much as an arm has at 25 pixels
  for (int i = 0; i < BONES; i++) {
    vec2 e = uNow[i].zw - uNow[i].xy, o = was[i].zw - was[i].xy, q = p - uNow[i].xy;
    float l = max(dot(e, e), 60.0);
    float along = dot(q, e) / l;
    vec2 off = q - e * clamp(along, 0.0, 1.25);
    float w = 1.0 / ((dot(off, off) + 9.0) * (dot(off, off) + 9.0));
    way += w * (was[i].xy + o * along + vec2(-o.y, o.x) * dot(q, vec2(-e.y, e.x)) / sqrt(l * max(dot(o, o), 60.0)) - p);
    all += w;
  }
  return clamp((p + way / all - uFrame.xy) / uFrame.zw, 0.002, 0.998);
}
#endif

void main() {
  vec2 uv = vec2(vLie.x / vLie.z, vLie.y / vLie.w);
  #ifdef FLIP
  vec2 un = uv;
  #ifdef BONES
  if (uMix > 0.0) {
    vec2 p = uFrame.xy + uv * uFrame.zw;
    uv = taken(p, uWas);
    un = taken(p, uWill);
  }
  #endif
  #endif
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  dx.x += dx.x < 0.0 ? -uSmear : uSmear;
  // While the train runs, a pixel sees a stretch of the piece go by: the card averages along it.
  #define LOOK(i) (uSmear > 0.0 ? textureGrad(tSheet, uAt[i].xy + uv * uAt[i].zw, dx * uAt[i].zw, dy * uAt[i].zw) : texture(tSheet, uAt[i].xy + uv * uAt[i].zw))
  vec4 c = LOOK(0);
  #ifdef FLIP
  #define THEN(i) textureGrad(tNext, uNext[i].xy + un * uNext[i].zw, dx * uNext[i].zw, dy * uNext[i].zw)
  vec4 n = uMix > 0.0 ? THEN(0) : c;
  float both = mix(c.a, n.a, uMix);
  vec2 share = vec2(c.a * (1.0 - uMix), n.a * uMix) / max(both, 1e-4);
  c.a = both;
  #endif
  float a = c.a * uShow;
  #ifdef EDGES
  float edge = smoothstep(0.0, uEdges.x, uv.x) * smoothstep(1.0, uEdges.y, uv.x);
  a *= mix(1.0, edge, smoothstep(uEdges.z, uEdges.z * 1.25, vLie.w));
  #endif
  #ifdef KEEP
  a *= smoothstep(uKeep.x - uKeep.z, uKeep.x + uKeep.z, vP.x) * smoothstep(uKeep.y + uKeep.z, uKeep.y - uKeep.z, vP.x);
  #endif
  #ifdef GAP
  a *= 1.0 - smoothstep(uGap.x - uGap.z, uGap.x + uGap.z, vP.x) * smoothstep(uGap.y + uGap.z, uGap.y - uGap.z, vP.x);
  #endif
  #ifdef SINK
  // The mist lies in wisps and draws past slowly.
  float wisp = 0.72 * vnoise(vec3(vOwn.x * 0.20 - uTime * 0.018, vOwn.y * 0.30, vP.z)) + 0.28 * vnoise(vec3(vOwn.x * 0.85 - uTime * 0.05, vOwn.y * 1.1, vP.z + 7.0));
  a *= smoothstep(uSink.x, uSink.y, vOwn.y + (uSink.y - uSink.x) * 0.7 * (wisp - 0.5));
  #endif
  if (a < 0.004) discard;
  vec3 sum = light(c.rgb, 1.0) * uGain[0];
  // A light that is out at this hour costs nothing.
  #ifdef FLIP
  if (uMix > 0.0) sum = sum * share.x + light(n.rgb, 1.0) * uThen[0] * share.y;
  #define LIT(i) if (dot(uGain[i], vec3(1.0)) > 0.0) sum += (uMix > 0.0 ? light(LOOK(i).rgb, 1.0) * uGain[i] * share.x + light(THEN(i).rgb, 1.0) * uThen[i] * share.y : light(LOOK(i).rgb, 1.0) * uGain[i])
  #else
  #define LIT(i) if (dot(uGain[i], vec3(1.0)) > 0.0) sum += light(LOOK(i).rgb, 1.0) * uGain[i]
  #endif
  #if LIGHTS > 1
  LIT(1) LIT1;
  #endif
  #if LIGHTS > 2
  LIT(2) LIT2;
  #endif
  #if LIGHTS > 3
  LIT(3) LIT3;
  #endif
  #ifdef WORDS
  vec2 f = (vOwn.xy - uFace.xy) / uFace.zw;
  if (f.x > 0.0 && f.x < 1.0 && f.y > 0.0 && f.y < 1.0) sum *= texture(tWords, f).rgb;
  #endif
  #ifdef GLINT
  // Single crystals catch a lamp and go out again as the head moves. Never smaller than a pixel, so they do not turn to noise.
  vec2 g = floor(vOwn.xz * vec2(120.0, 60.0));
  float s = hash(g);
  float tw = hash(g + floor((uEye.x + uEye.y) * 45.0 + s * 7.0 + uTime * 0.5));
  vec2 o = fract(vOwn.xz * vec2(120.0, 60.0)) - vec2(0.3 + 0.4 * hash(g + 5.0), 0.3 + 0.4 * hash(g + 9.0));
  float dot_ = smoothstep(0.42, 0.10, length(o));
  sum += sum * step(0.9935, s) * smoothstep(0.62, 1.0, tw) * dot_ * uGlint * smoothstep(0.02, 0.12, sum.g);
  #endif
  #ifdef SPARK
  // The low sun in the crystals: one here and there throws its ray right at us, white or in a colour of its own. Cells of two or three pixels at any distance.
  float away = max(uEye.z - vP.z, 1.0);
  vec2 cell = exp2(floor(log2(away * vec2(0.0024, 0.0010 * away))));
  vec2 k = vOwn.xz / cell;
  vec2 n = floor(k);
  float ray = 0.5 + 0.5 * sin(hash(n + 3.0) * 6.283 + (uEye.x + uEye.y * 0.7) * 160.0 + uTime * (0.25 + 0.5 * hash(n + 7.0)));
  float lit = step(0.972, hash(n)) * smoothstep(0.80, 1.0, ray) * smoothstep(0.50, 0.12, length(fract(k) - 0.5));
  float toward = exp(-abs(vP.x / away + uMoonDir.x / uMoonDir.z) * 1.7);
  vec3 hue = mix(vec3(1.0), 0.5 + 0.5 * cos(6.283 * (hash(n + 11.0) + vec3(0.0, 0.33, 0.67))), 0.55);
  if (lit > 0.0) sum += light(textureGrad(tSheet, uAt[SPARK].xy + uv * uAt[SPARK].zw, dx * uAt[SPARK].zw, dy * uAt[SPARK].zw).rgb, 1.0) * uGain[SPARK] * hue * lit * toward * smoothstep(46.0, 24.0, away) * 9.0;
  #endif
  frag = vec4((sum * vMist.a + vMist.rgb) * a, a);
}
`;

/** The hands of a clock on a wall, dark on enamel. The dial itself is part of the picture. */
export const handsFragment = /* glsl */ `${HEAD}
${AIR}
uniform vec3 uLamp;        // the middle of the dial
uniform float uRadius;
uniform vec4 uHands;       // which way the short hand points, and the long one
in vec3 vP;
out vec4 frag;
float hand(vec2 p, vec2 way, float reach, float wide) {
  float t = clamp(dot(p, way), -0.12, reach);
  return length(p - way * t) - wide;
}
void main() {
  vec2 p = (vP.xy - uLamp.xy) / uRadius;
  float d = min(min(hand(p, uHands.xy, 0.5, 0.036), hand(p, uHands.zw, 0.78, 0.022)), length(p) - 0.062);
  float soft = fwidth(p.x);
  float a = smoothstep(0.5 * soft, -0.5 * soft, d);
  if (a < 0.004) discard;
  frag = vec4(throughMist(vec3(0.006, 0.011, 0.009), vP) * a, a);
}
`;

/** A lamp's glow in the mist: light gathered along the ray, cut by the shade, slowly stirred. */
export const haloVertex = /* glsl */ `${HEAD}
uniform mat4 uViewProj;
uniform vec3 uLamp;
uniform vec2 uSize;
uniform vec2 uShift;
in vec3 position;
out vec3 vP;
void main() {
  vP = uLamp + vec3(position.x * uSize.x + uShift.x, position.y * uSize.y + uShift.y, 0.0);
  gl_Position = uViewProj * vec4(vP, 1.0);
}
`;

export const haloFragment = /* glsl */ `${HEAD}
${AIR}
${NOISE}
uniform vec3 uLamp;
uniform vec3 uColour;
uniform float uPower;
uniform vec4 uCone;      // direction xyz, cosine of the edge (-1 = shines all round)
uniform float uCore;     // how wide the light itself is
uniform vec2 uDisc;      // a lens we look into: radius, strength
uniform float uFloor;    // where the ground is
uniform float uTime;
uniform vec2 uSize;
uniform vec2 uShift;
in vec3 vP;
out vec4 frag;
void main() {
  vec3 dir = normalize(vP - uEye);
  vec3 o = uEye - uLamp;
  float b = dot(dir, -o);
  float h = length(o + dir * b);
  float lens = uDisc.y * smoothstep(uDisc.x * 1.12, uDisc.x * 0.80, h) * (0.55 + 0.45 * smoothstep(uDisc.x, 0.0, h));
  h = sqrt(h * h + uCore * uCore);
  float t0 = atan(-3.2 / h), t1 = atan(3.2 / h);
  float sum = 0.0;
  float j = hash(gl_FragCoord.xy + fract(uTime) * 61.0);
  const int N = 6;
  for (int i = 0; i < N; i++) {
    float a = mix(t0, t1, (float(i) + j) / float(N));
    vec3 q = o + dir * (b + h * tan(a));
    vec3 n = q / (length(q) + 1e-4);
    float m = 1.0;
    if (uCone.w > -0.99) m = smoothstep(uCone.w - 0.05, uCone.w + 0.22, dot(n, uCone.xyz));
    vec3 w = q + uLamp;
    m *= 0.55 + 0.9 * vnoise((w + vec3(uOdo, 0.0, 0.0)) * 1.1 + vec3(-uTime * 0.16, uTime * 0.03, uTime * 0.05));
    m *= smoothstep(-0.1, 0.5, w.y - uFloor);
    sum += m;
  }
  sum *= (t1 - t0) / float(N) / h;
  vec2 e = (vP.xy - uLamp.xy - uShift) / uSize;
  float edge = smoothstep(1.0, 0.45, length(e));
  frag = vec4(uColour * (uPower * sum * edge + lens), lens > 0.0 ? min(lens, 0.9) : 0.0);
}
`;

function flakeLight(): string {
  return /* glsl */ `
uniform vec4 uLamps[${LAMPS}];      // position, power
uniform vec3 uLampColour[${LAMPS}];
uniform vec4 uLampCone[${LAMPS}];
uniform vec3 uFlakeSky;            // what the sky alone gives a flake
vec3 flakeLight(vec3 p) {
  vec3 sum = uFlakeSky;
  for (int i = 0; i < ${LAMPS}; i++) {
    vec3 q = p - uLamps[i].xyz;
    float r2 = dot(q, q) + 0.05;
    float m = 1.0;
    if (uLampCone[i].w > -0.99) m = smoothstep(uLampCone[i].w - 0.05, uLampCone[i].w + 0.25, dot(q / sqrt(r2), uLampCone[i].xyz));
    sum += uLampColour[i] * uLamps[i].w * m / r2;
  }
  return sum;
}
`;
}

export const flakeVertex = /* glsl */ `${HEAD}
${AIR}
${flakeLight()}
uniform mat4 uViewProj;
uniform vec3 uBoxMin;
uniform vec3 uBox;
uniform float uShift;      // how far the carriage has come, less whole boxes
uniform vec4 uLens;
uniform float uTime;
uniform float uPixel;     // screen pixels per picture pixel
uniform float uSize;
uniform float uSpeed;     // of the train, metres a second
uniform float uGain;
uniform vec3 uRoof;       // it does not snow below it: from, to, and how far off its edge is
in vec3 position;         // corner
in vec4 aSeed;
out vec2 vC;
out vec3 vL;
out float vSoft;
void main() {
  float fall = 0.75 + 0.55 * aSeed.w;
  vec3 v = vec3(-0.42 - 0.22 * aSeed.y, -fall, 0.10);
  vec3 p = aSeed.xyz * uBox + v * uTime;
  p.x += 0.10 * sin(uTime * (0.8 + aSeed.w) + aSeed.z * 40.0) + 0.05 * sin(uTime * 2.1 + aSeed.x * 60.0);
  p.z += 0.08 * cos(uTime * (0.7 + aSeed.y) + aSeed.w * 40.0);
  p.x = uBoxMin.x + mod(p.x - uShift, uBox.x);
  p.y = uBoxMin.y + mod(p.y, uBox.y);
  p.z = uBoxMin.z + mod(p.z, uBox.z);
  float d = -(p.z - uEye.z);
  float r = uSize * (0.6 + 0.8 * aSeed.w * aSeed.w);
  float px = uLens.x * r / d * uPixel;
  float grow = max(px, 0.62) / px;
  vL = flakeLight(p) * uGain / (grow * grow);
  vSoft = clamp((px - 2.0) / 10.0, 0.0, 1.0);
  vL *= mix(1.0, 0.35, vSoft);
  vec3 q = p;
  vec2 off = position.xy * r * grow;
  // Streak along the way the flake crosses the pane while the train still rolls.
  float streak = clamp(abs(uSpeed) * 0.010 / (r * grow), 0.0, 7.0);
  off.x *= 1.0 + streak;
  vL /= 1.0 + streak * 0.8;
  off.y *= 1.15;
  q.xy += off;
  vC = position.xy;
  gl_Position = d > uRoof.z && p.x > uRoof.x && p.x < uRoof.y ? vec4(2.0, 2.0, 2.0, 1.0) : uViewProj * vec4(q, 1.0);
}
`;

export const flakeFragment = /* glsl */ `${HEAD}
in vec2 vC;
in vec3 vL;
in float vSoft;
out vec4 frag;
void main() {
  float r = length(vC);
  float a = mix(smoothstep(1.0, 0.25, r), smoothstep(1.0, 0.75, r) * (0.75 + 0.25 * r), vSoft);
  if (a < 0.01) discard;
  frag = vec4(vL * a, a * 0.55 * min(1.0, dot(vL, vec3(0.6)) * 3.0));
}
`;

/** Powder shaken off an edge: each grain lets go in its own moment, finds its falling speed and drifts off. */
export const powderVertex = /* glsl */ `${HEAD}
${flakeLight()}
uniform mat4 uViewProj;
uniform vec3 uEye;
uniform vec4 uFrom;       // left end, height, length, depth
uniform vec4 uLens;
uniform float uAge;       // seconds since the blow
uniform float uSize;
uniform float uPixel;
in vec3 position;
in vec4 aSeed;
out vec2 vC;
out vec3 vL;
out float vSoft;
void main() {
  // Clumps: most grains come off in a few places.
  float place = fract(aSeed.x * 5.0);
  float clump = (floor(aSeed.x * 5.0) + 0.5 + (place - 0.5) * (0.35 + 0.65 * aSeed.y)) / 5.0;
  float t = uAge - aSeed.y * aSeed.y * 0.55 - 0.12 * floor(aSeed.x * 5.0) * aSeed.w;
  float speed = 0.55 + 1.25 * aSeed.w * aSeed.w;
  float k = 9.8 / speed;
  float s = max(t, 0.0);
  float y = speed * (s - (1.0 - exp(-k * s)) / k);
  vec3 p = vec3(uFrom.x + clump * uFrom.z, uFrom.y + 0.05 * aSeed.z - y, uFrom.w + 0.16 * aSeed.z);
  p.x += -0.30 * s * (1.3 - aSeed.w) + 0.05 * sin(s * 3.0 + aSeed.z * 30.0) * s;
  float r = uSize * (0.35 + 0.9 * aSeed.z * aSeed.w);
  float px = uLens.x * r / -(p.z - uEye.z) * uPixel;
  float grow = max(px, 0.6) / px;
  vL = flakeLight(p) * 0.85 / (grow * grow) * step(0.0, t) * smoothstep(2.6 - aSeed.y, 1.1 - 0.5 * aSeed.y, s);
  vSoft = 0.0;
  vC = position.xy;
  vec2 off = position.xy * r * grow;
  off.y *= 1.0 + min(speed * 0.010 / (r * grow), 2.5);
  p.xy += off;
  gl_Position = uViewProj * vec4(p, 1.0);
}
`;

/** Ground mist: a wide sheet standing across the clearing, thicker low down, drifting. */
export const mistVertex = /* glsl */ `${HEAD}
uniform mat4 uViewProj;
uniform vec4 uSheet;      // depth, half width, foot, height
uniform vec3 uEye;
in vec3 position;
out vec3 vP;
void main() {
  vP = vec3(position.x * uSheet.y, uSheet.z + (position.y * 0.5 + 0.5) * uSheet.w, uSheet.x);
  gl_Position = uViewProj * vec4(vP, 1.0);
}
`;

export const mistFragment = /* glsl */ `${HEAD}
${NOISE}
${flakeLight()}
uniform vec4 uSheet;
uniform float uTime;
uniform float uAmount;
uniform float uOdo;
uniform vec3 uTint;
in vec3 vP;
out vec4 frag;
void main() {
  float y = (vP.y - uSheet.z) / uSheet.w;
  vec3 q = vec3((vP.x + uOdo) * 0.20 - uTime * 0.045, vP.y * 0.62 + uTime * 0.012, uSheet.x * 0.3 + uTime * 0.018);
  float n = fbm(q + 0.8 * vnoise(q * 1.7 + 3.0));
  float a = smoothstep(0.30, 0.78, n) * smoothstep(0.0, 0.10, y) * pow(1.0 - y, 1.7) * uAmount;
  vec3 c = uTint + flakeLight(vP) * 0.16;
  frag = vec4(c * a, a);
}
`;

/** Smoke from the stove: rises, leans with the wind, lit warm from below and cold from the side. */
export const smokeVertex = /* glsl */ `${HEAD}
uniform mat4 uViewProj;
uniform vec3 uFoot;
uniform vec2 uSize;
in vec3 position;
out vec2 vUv;
out vec3 vP;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  vP = uFoot + vec3((vUv.x - 0.82) * uSize.x, vUv.y * uSize.y, 0.0);
  gl_Position = uViewProj * vec4(vP, 1.0);
}
`;

export const smokeFragment = /* glsl */ `${HEAD}
${AIR}
${NOISE}
uniform float uTime;
uniform vec2 uSize;
uniform vec3 uWarm;
uniform vec3 uCold;
in vec2 vUv;
in vec3 vP;
out vec4 frag;
void main() {
  float y = vUv.y * uSize.y;
  float x = (vUv.x - 0.82) * uSize.x;
  // It goes the way the snow goes.
  float gust = vnoise(vec3(uTime * 0.13, 7.0, 2.0)) - 0.5;
  float axis = -(0.30 + 0.16 * gust) * y - (0.46 + 0.20 * gust) * y * y + (vnoise(vec3(y * 1.5 - uTime * 0.7, 3.0, 1.0)) - 0.5) * 0.30 * y;
  float w = 0.120 + 0.30 * y;
  float d = (x - axis) / w;
  if (abs(d) > 1.6) discard;
  // Puffs: rolling, growing as they climb.
  float grow = 1.0 / (0.34 + 0.52 * y);
  vec3 q = vec3((x - axis) * 2.3 * grow, 6.4 * log(0.34 + 0.52 * y) - uTime * 1.25, uTime * 0.13);
  q += 0.75 * vec3(vnoise(q * 1.1 + 4.0), vnoise(q * 1.1 + 9.0), 0.0);
  float n = fbm(q);
  float body = 0.52 + (n - 0.47) * 2.3 - 0.60 * d * d;
  float dens = smoothstep(0.06, 0.80, body);
  dens *= smoothstep(0.0, 0.05, y) * smoothstep(uSize.y, uSize.y * 0.30, y);
  float a = dens * mix(0.80, 0.12, smoothstep(0.0, 2.2, y));
  // Lit from the right by the moon: each puff has a bright side.
  float far = fbm(q + vec3(0.34, 0.30, 0.0));
  float side = clamp(0.42 + (n - far) * 3.2 + 0.22 * d, 0.0, 1.4);
  vec3 c = uCold * (0.30 + 1.35 * side) + uWarm * exp(-y * 3.2);
  c = throughMist(c, vP);
  frag = vec4(c * a, a);
}
`;

/** Breath: one soft puff at the scarf, every few seconds. */
export const breathVertex = /* glsl */ `${HEAD}
uniform mat4 uViewProj;
uniform vec3 uMouth;
uniform float uAge;
in vec3 position;
out vec2 vC;
void main() {
  float s = 0.05 + 0.20 * uAge;
  vec3 p = uMouth + vec3(-0.10 - 0.24 * uAge + position.x * s * 1.25, 0.02 + 0.10 * uAge + position.y * s, 0.0);
  vC = position.xy;
  gl_Position = uViewProj * vec4(p, 1.0);
}
`;

export const breathFragment = /* glsl */ `${HEAD}
${NOISE}
uniform float uAge;
uniform float uTime;
uniform vec3 uColour;
in vec2 vC;
out vec4 frag;
void main() {
  float n = fbm(vec3(vC * 1.7 + 3.0, uTime * 0.35));
  float a = smoothstep(1.0, 0.05, length(vC)) * smoothstep(0.22, 0.75, n) * smoothstep(0.0, 0.12, uAge) * pow(1.0 - uAge, 1.6) * 0.5;
  frag = vec4(uColour * a, a * 0.8);
}
`;

export const skyFragment = /* glsl */ `${HEAD}
${NOISE}
uniform vec2 uView;
uniform vec4 uLens;
uniform float uScale;
uniform vec2 uCentre;
uniform vec3 uLow;
uniform vec3 uHigh;
uniform vec2 uMoon;       // tangent of its place in the sky
uniform float uMoonPower;
uniform vec2 uSun;        // the same of the sun
uniform vec3 uGlow;       // colour of its light in the haze
uniform float uSunPower;
uniform float uTime;
#ifdef SHEET
uniform float uShow;        // hung once more before a country we have left
#endif
in vec2 vUv;
out vec4 frag;

// The moon as everybody knows it: its seas, the bright crater low down with its rays, a ball that gets darker toward the rim. p: 1 is its rim.
float sea(vec2 p, vec2 at, vec2 size) { vec2 q = (p - at) / size; return exp(-pow(dot(q, q), 1.6)); }
vec3 moon(vec2 p) {
  vec2 q = p + 0.13 * vec2(fbm(vec3(p * 3.1, 2.0)) - 0.5, fbm(vec3(p * 3.1, 7.0)) - 0.5);
  float seas = sea(q, vec2(-0.27, 0.47), vec2(0.33, 0.30)) + sea(q, vec2(0.20, 0.42), vec2(0.20, 0.19)) + sea(q, vec2(0.38, 0.14), vec2(0.25, 0.21))
    + sea(q, vec2(0.74, 0.29), vec2(0.11, 0.13)) + 0.85 * sea(q, vec2(-0.62, 0.08), vec2(0.28, 0.42)) + 0.8 * sea(q, vec2(-0.24, -0.30), vec2(0.30, 0.18))
    + sea(q, vec2(-0.57, -0.37), vec2(0.13, 0.13)) + 0.9 * sea(q, vec2(0.62, -0.10), vec2(0.15, 0.19)) + 0.7 * sea(q, vec2(0.45, -0.24), vec2(0.11, 0.11)) + 0.6 * sea(q, vec2(0.02, 0.80), vec2(0.52, 0.07));
  vec2 k = p - vec2(-0.12, -0.70);
  float r = length(k);
  float rays = exp(-r * 2.6) * smoothstep(0.52, 0.80, vnoise(vec3(atan(k.y, k.x) * 3.2, 1.0, 5.0))) + 0.7 * exp(-r * r * 160.0);
  float land = 0.90 + 0.26 * (fbm(vec3(p * 7.0, 3.0)) - 0.5) + 0.16 * rays;
  float ball = 0.70 + 0.30 * sqrt(max(0.0, 1.0 - dot(p, p)));
  return vec3(1.13, 1.17, 1.14) * land * mix(1.0, 0.46, clamp(seas, 0.0, 1.0)) * ball;
}

void main() {
  vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uView;
  vec2 t = vec2(px.x - uCentre.x, uCentre.y - px.y) / (uLens.x * uScale);     // tangents
  float up = clamp(t.y / 0.36, 0.0, 1.0);
  vec3 c = mix(uLow, uHigh, pow(up, 0.75));
  // Moon behind thin cloud.
  vec2 off = t - uMoon;
  float d = length(off);
  vec2 drift = vec2(t.x * 4.6 - uTime * 0.004, t.y * 17.0 + t.x * 1.3);
  float cloud = fbm(vec3(drift, 1.0));
  float veil = smoothstep(0.40, 0.74, cloud);
  // The side of a cloud that looks at the moon is lit through: there it gets thinner toward the light.
  float lining = 0.0;
  if (uMoonPower > 0.0 && d < 0.42) lining = clamp((cloud - fbm(vec3(drift - off / max(d, 1e-3) * vec2(0.10, 0.36), 1.0))) * 5.0, 0.0, 1.0) * smoothstep(0.34, 0.50, cloud) * exp(-d * 7.5);
  c += vec3(0.62, 0.80, 0.92) * (0.050 * exp(-d * 9.0) + 0.15 * exp(-d * 34.0) + 0.17 * lining) * (0.8 + 0.7 * veil) * uMoonPower;
  c += vec3(0.055, 0.080, 0.090) * veil * exp(-d * 3.2) * 1.1 * uMoonPower;
  if (d < 0.018) c = mix(c, moon(off / 0.0158), smoothstep(0.0164, 0.0154, d) * (1.0 - 0.45 * veil) * min(uMoonPower, 1.0));
  // Stars, fewer near the moon and the haze.
  vec2 g = t * 190.0;
  vec2 id = floor(g);
  float h = hash(id);
  vec2 o = vec2(hash(id + 7.0), hash(id + 13.0)) * 0.7 + 0.15;
  float bright = pow(hash(id + 21.0), 6.0);
  float s = smoothstep(0.10 + 0.07 * bright, 0.0, length(fract(g) - o)) * step(0.940, h);
  float tw = 0.75 + 0.25 * sin(uTime * (1.0 + 3.0 * hash(id + 3.0)) + h * 90.0);
  c += vec3(0.75, 0.88, 1.0) * s * tw * (0.17 + 1.05 * bright) * smoothstep(0.03, 0.16, t.y) * smoothstep(0.02, 0.22, d) * (1.0 - veil * 0.8) * uMoonPower;
  // The sun: wide along the horizon, then a glow, then the disc in it. Thin bars of cloud catch its light from below.
  if (uSunPower > 0.0) {
    vec2 q = t - uSun;
    float r = length(q);
    float bars = smoothstep(0.50, 0.74, fbm(vec3(t.x * 3.2 + uTime * 0.0016, t.y * 34.0 + t.x * 1.6, 4.0))) * smoothstep(0.012, 0.05, t.y) * smoothstep(0.30, 0.12, t.y);
    float wide = exp(-length(q * vec2(0.85, 2.4)) * 5.0);
    c += uGlow * (0.62 * wide * (1.0 + 0.55 * bars) + 1.5 * exp(-r * 13.0)) * uSunPower * 1.6;
    c += vec3(1.0, 0.80, 0.50) * 6.4 * exp(-r * 55.0) * uSunPower;
    c = mix(c, vec3(37.0, 29.5, 18.5), smoothstep(0.0150, 0.0115, r) * min(uSunPower, 1.0) * smoothstep(-0.012, 0.004, t.y));
  }
#ifdef SHEET
  frag = vec4(c, 1.0) * uShow;
#else
  frag = vec4(c, 1.0);
#endif
}
`;

export const quadVertex = /* glsl */ `${HEAD}
in vec3 position;
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

export const downFragment = /* glsl */ `${HEAD}
uniform sampler2D tMap;
uniform vec2 uTexel;
in vec2 vUv;
out vec4 frag;
void main() {
  vec3 s = texture(tMap, vUv).rgb * 4.0;
  s += texture(tMap, vUv + uTexel * vec2(-1.0, -1.0)).rgb;
  s += texture(tMap, vUv + uTexel * vec2(1.0, -1.0)).rgb;
  s += texture(tMap, vUv + uTexel * vec2(-1.0, 1.0)).rgb;
  s += texture(tMap, vUv + uTexel * vec2(1.0, 1.0)).rgb;
  frag = vec4(min(s / 8.0, vec3(60.0)), 1.0);
}
`;

export const upFragment = /* glsl */ `${HEAD}
uniform sampler2D tMap;
uniform sampler2D tAdd;
uniform vec2 uTexel;
uniform float uMix;
in vec2 vUv;
out vec4 frag;
void main() {
  vec3 s = texture(tMap, vUv + uTexel * vec2(-2.0, 0.0)).rgb + texture(tMap, vUv + uTexel * vec2(2.0, 0.0)).rgb
         + texture(tMap, vUv + uTexel * vec2(0.0, -2.0)).rgb + texture(tMap, vUv + uTexel * vec2(0.0, 2.0)).rgb
         + 2.0 * (texture(tMap, vUv + uTexel * vec2(-1.0, 1.0)).rgb + texture(tMap, vUv + uTexel * vec2(1.0, 1.0)).rgb
         + texture(tMap, vUv + uTexel * vec2(-1.0, -1.0)).rgb + texture(tMap, vUv + uTexel * vec2(1.0, -1.0)).rgb);
  frag = vec4(mix(texture(tAdd, vUv).rgb, s / 12.0, uMix), 1.0);
}
`;

/** The pane: frost creeping in from the edges, melted breath-holes, our own lamp in the reflection. */
export const glassFragment = /* glsl */ `${HEAD}
uniform sampler2D tOut;
uniform sampler2D tSoft;
uniform sampler2D tHaze;
uniform sampler2D tFrost;
uniform vec2 uView;
uniform vec4 uLens;
uniform float uScale;
uniform vec2 uCentre;
uniform vec3 uHead;        // where the eyes are, relative to their resting place
uniform vec4 uPane;        // centre x, centre height, half width, half height
uniform vec4 uPaneB;       // corner radius, frost reach, our lamp's reflection: strength, height above the middle
uniform float uFrost;      // how much of the ice is left
uniform float uMirror;     // how bright our lamp burns
uniform float uTime;
in vec2 vUv;
out vec4 frag;

// The little lamp on the wall behind us: pleated shade with the bulb showing through, a stem and a foot.
float shade(vec2 q) {
  float up = clamp(q.y * 0.5 + 0.5, 0.0, 1.0);
  float w = mix(1.0, 0.50, up);
  float cloth = smoothstep(w + 0.09, w - 0.09, abs(q.x)) * smoothstep(1.08, 0.94, abs(q.y));
  vec2 bulb = q * vec2(1.25, 0.95) + vec2(0.0, 0.25);
  float lit = (0.42 + 0.95 * exp(-dot(bulb, bulb) * 1.5)) * (0.88 + 0.12 * cos(q.x / w * 21.0));
  float rim = (0.55 * smoothstep(0.13, 0.03, abs(q.y + 1.0)) + 0.25 * smoothstep(0.11, 0.03, abs(q.y - 1.0))) * smoothstep(w + 0.12, w - 0.02, abs(q.x));
  float brass = smoothstep(0.10, 0.04, abs(q.x)) * smoothstep(-2.35, -2.25, q.y) * smoothstep(-0.98, -1.06, q.y) + smoothstep(0.52, 0.40, abs(q.x)) * smoothstep(0.12, 0.04, abs(q.y + 2.34));
  return cloth * lit + rim + brass * 0.34;
}

float box(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }

void main() {
  vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uView;
  vec2 t = vec2(px.x - uCentre.x, uCentre.y - px.y) / (uLens.x * uScale);
  vec2 g = vec2(uHead.x, uLens.w + uHead.y) + t * (1.12 + uHead.z) - uPane.xy;      // place on the glass, metres
  float inside = -box(g, uPane.zw, uPaneB.x);
  // The ice: how thick it is, how it slopes, where it sparkles.
  vec2 at = g / (uPane.zw * 2.24) + 0.5;
  vec3 f = texture(tFrost, at).rgb;
  vec2 step1 = 1.0 / vec2(textureSize(tFrost, 0));
  vec2 slope = vec2(texture(tFrost, at + vec2(step1.x, 0.0)).g - texture(tFrost, at - vec2(step1.x, 0.0)).g, texture(tFrost, at + vec2(0.0, step1.y)).g - texture(tFrost, at - vec2(0.0, step1.y)).g);
  // Frost reaches further in the lower corners.
  float reach = 1e-4 + uPaneB.y * uFrost * (1.0 + 0.9 * smoothstep(0.0, -uPane.w, g.y) + 0.8 * smoothstep(uPane.z * 0.5, uPane.z, abs(g.x)));
  float edge = 1.0 - clamp(inside / reach, 0.0, 1.0);
  float ice = smoothstep(1.0 - edge * 1.05, 1.18 - edge * 0.85, f.r * 0.85 + 0.22 * edge) * smoothstep(0.0, 0.25, edge);
  float film = 0.16 * edge * edge * uFrost + 0.005;
  vec2 bend = clamp(slope * 1.0, -0.4, 0.4) * 0.030 * ice;
  vec2 uv = vUv + bend;
  vec3 clear = texture(tOut, vUv + bend * 0.3).rgb;
  vec3 soft = texture(tSoft, uv).rgb;
  vec3 haze = texture(tHaze, uv).rgb;
  vec3 c = mix(clear, soft * 0.80 + haze * 0.35, clamp(ice * 0.92 + film, 0.0, 0.96));
  // Ice catches whatever is bright behind it, and where nothing is, a little of the light all around.
  vec3 around = haze / max(max(haze.r, haze.g), max(haze.b, 1e-4));
  c += (haze * 0.55 + 0.011 * mix(vec3(0.55, 0.91, 1.09), around, 0.8)) * ice * (0.35 + 1.5 * f.b);
  // The shaded lamp over the sleeper's shoulder, doubled by two panes.
  vec2 r = (g - vec2(0.052 - uHead.x * 1.6, uPaneB.w - uHead.y * 1.6)) / 0.020;
  c += vec3(1.0, 0.60, 0.28) * uPaneB.z * uMirror * (0.042 * shade(r) + 0.015 * shade(r - vec2(0.30, 0.14)) + 0.008 * exp(-dot(r, r) * 0.05)) * (1.0 - ice * 0.7);
  frag = vec4(c, 1.0);
}
`;

export const cabinVertex = /* glsl */ `${HEAD}
uniform mat4 uViewProj;
uniform vec4 uRect;
uniform vec4 uLens;
uniform vec4 uCuts;        // picture px: the wood stretches between the first two and between the last two
uniform float uSpread;     // how far each side moves out
uniform float uLower;      // metres this thing is held below its place
in vec3 position;
out vec3 vQ;
out vec3 vP;
void main() {
  float d = position.z;
  float x = position.x;
  float s = -1.0 + clamp((x - uCuts.x) / (uCuts.y - uCuts.x), 0.0, 1.0) + clamp((x - uCuts.z) / (uCuts.w - uCuts.z), 0.0, 1.0);
  vec3 p = vec3((x + s * uSpread - uLens.y) / uLens.x * d, uLens.w - (position.y - uLens.z) / uLens.x * d - uLower, -d);
  vQ = vec3((position.xy - uRect.xy) / uRect.zw * d, d);
  vP = p;
  gl_Position = uViewProj * vec4(p, 1.0);
}
`;

export const cabinFragment = /* glsl */ `${HEAD}
${DECODE}
uniform sampler2D tCabin;
uniform sampler2D tOutside;
uniform vec4 uRect;
uniform vec2 uTop;
uniform vec3 uLamp;        // how our own lamp shows on this thing
uniform float uOwn;        // and how bright it burns now
uniform vec3 uOutside;     // what comes in through the window now
uniform float uDay;        // how much of a day it is
uniform vec3 uByDay;       // and how much of that light this thing gives back
uniform float uShow;       // how much of this thing is there
#ifdef WORDS
uniform sampler2D tWords;
uniform mat3 uWords;
#endif
#ifdef REFRACT
uniform sampler2D tRefract;
uniform sampler2D tTint;
uniform sampler2D tSoft;
uniform mat4 uFar;         // the country, as the eye sees it
#endif
in vec3 vQ;
in vec3 vP;
out vec4 frag;
void main() {
  vec2 uv = vQ.xy / vQ.z;
  vec4 c = texture(tCabin, uv);
  float a = c.a * uShow;
  vec3 lamp = light(c.rgb, uTop.x) * uLamp;
  vec3 back = light(texture(tOutside, uv).rgb, uTop.y) * uOutside;
  // By day the whole room gives light: walls and ceiling send some of it back to where the window does not reach.
  vec3 sum = lamp * (uOwn + vec3(0.78, 1.16, 1.60) * uByDay * uDay) + back * mix(vec3(1.0), uByDay, uDay);
  #ifdef WORDS
  // By day the card stands against the light: some of it comes through the paper, and the eye still sees the colour it knows.
  sum = mix(sum, lamp * uOwn + dot(back, vec3(0.2126, 0.7152, 0.0722)) * vec3(3.5, 3.6, 3.3), uDay);
  vec3 h = uWords * vec3(uRect.xy + uv * uRect.zw, 1.0);
  vec4 w = texture(tWords, h.xy / h.z);
  sum *= w.rgb;
  a *= w.a;
  #endif
  if (a < 0.004) discard;
  #ifdef REFRACT
  // The night outside, bent by the glass and coloured by the tea.
  vec3 r = texture(tRefract, uv).rgb;
  vec4 s = uFar * vec4((r.r - 0.5) * 28.0, 2.5 + (r.g - 0.5) * 14.0, -9.6, 1.0);
  vec2 q = clamp(s.xy / s.w * 0.5 + 0.5, 0.002, 0.998);
  sum += texture(tSoft, q).rgb * texture(tTint, uv).rgb * smoothstep(0.02, 0.3, r.b);
  #endif
  frag = vec4(sum * a, a);
}
`;

/** Steam over the tea: two thin sheets that twist and part. */
export const steamVertex = /* glsl */ `${HEAD}
uniform mat4 uViewProj;
uniform vec4 uCup;         // x, height, depth, width
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  vec3 p = vec3(uCup.x + position.x * uCup.w, uCup.y + vUv.y * uCup.w * 3.0, uCup.z);
  gl_Position = uViewProj * vec4(p, 1.0);
}
`;

export const steamFragment = /* glsl */ `${HEAD}
${NOISE}
uniform float uTime;
uniform vec3 uColour;
in vec2 vUv;
out vec4 frag;
void main() {
  float y = vUv.y;
  float x = (vUv.x - 0.5) * 2.0;
  float sway = (vnoise(vec3(y * 1.7 - uTime * 0.42, uTime * 0.13, 5.0)) - 0.5) * 1.1 * y;
  float w = mix(0.36, 0.62, y);
  float d = (x - sway) / w;
  vec3 q = vec3((x - sway) * 1.6, y * 2.3 - uTime * 0.36, uTime * 0.12);
  float n = fbm(q + 0.9 * vec3(vnoise(q * 1.3), vnoise(q * 1.3 + 7.0), 0.0));
  float strand = smoothstep(0.10, 0.0, abs(n - 0.47)) * 0.65 + smoothstep(0.42, 0.75, n) * 0.35;
  float a = strand * smoothstep(1.0, 0.1, abs(d)) * smoothstep(0.0, 0.10, y) * pow(1.0 - y, 1.3);
  frag = vec4(uColour * a, a * 0.12);
}
`;

/** Film: bloom, AgX curve, a cold shadow and a warm light, vignette, grain. */
export const gradeFragment = /* glsl */ `${HEAD}
${NOISE}
uniform sampler2D tMap;
uniform sampler2D tBloom;
uniform float uBloom;
uniform float uExposure;
uniform float uCorners;   // how much darker the corners are
uniform float uTime;
uniform float uFade;
uniform vec2 uView;
in vec2 vUv;
out vec4 frag;

const mat3 LINEAR_SRGB_TO_LINEAR_REC2020 = mat3(vec3(0.6274, 0.0691, 0.0164), vec3(0.3293, 0.9195, 0.0880), vec3(0.0433, 0.0113, 0.8956));
const mat3 LINEAR_REC2020_TO_LINEAR_SRGB = mat3(vec3(1.6605, -0.1246, -0.0182), vec3(-0.5876, 1.1329, -0.1006), vec3(-0.0728, -0.0083, 1.1187));
const mat3 AgXInset = mat3(vec3(0.856627153315983, 0.137318972929847, 0.11189821299995), vec3(0.0951212405381588, 0.761241990602591, 0.0767994186031903), vec3(0.0482516061458583, 0.101439036467562, 0.811302368396859));
const mat3 AgXOutset = mat3(vec3(1.1271005818144368, -0.1413297634984383, -0.14132976349843826), vec3(-0.11060664309660323, 1.157823702216272, -0.11060664309660294), vec3(-0.016493938717834573, -0.016493938717834257, 1.2519364065950405));

vec3 curve(vec3 x) {
  vec3 x2 = x * x, x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}

vec3 film(vec3 c) {
  c = AgXInset * (LINEAR_SRGB_TO_LINEAR_REC2020 * c);
  c = log2(max(c, 1e-10));
  c = clamp((c + 12.47393) / (4.026069 + 12.47393), 0.0, 1.0);
  c = curve(c);
  // Look: a little more contrast and colour, shadows toward the site's green-black.
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = pow(max(c, 0.0), vec3(1.22, 1.17, 1.19));
  l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = l + (c - l) * 1.16;
  c = AgXOutset * c;
  c = pow(max(c, 0.0), vec3(2.2));
  c = LINEAR_REC2020_TO_LINEAR_SRGB * c;
  return clamp(c, 0.0, 1.0);
}

void main() {
  vec3 c = texture(tMap, vUv).rgb;
  vec3 b = texture(tBloom, vUv).rgb;
  c = mix(c, b, uBloom);
  vec2 q = (vUv - 0.5) * vec2(min(1.25, uView.x / uView.y / 1.3), 1.0);
  c *= 1.0 - uCorners * smoothstep(0.32, 0.98, length(q));
  c = film(c * uExposure);
  c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  float g = hash(gl_FragCoord.xy + fract(uTime * 7.0) * 311.0) - 0.5;
  float l = dot(c, vec3(0.3, 0.6, 0.1));
  c += g * mix(0.030, 0.012, l);
  c *= uFade;
  frag = vec4(c, 1.0);
}
`;
