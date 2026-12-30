/**
 * Draws the ride: the country outside, far to near, then the pane, the compartment, and the film.
 * Everything outside is measured from the carriage, so no number grows with the way travelled.
 */
import {
  type BufferGeometry, Camera, InstancedBufferAttribute, InstancedBufferGeometry, LinearSRGBColorSpace, Matrix4, Mesh, NoToneMapping, RawShaderMaterial, Scene,
  Texture, Vector2, Vector3, Vector4, WebGLRenderer, type WebGLRenderTarget,
} from 'three';
import type { Air, RGB } from './air.ts';
import { Cabin } from './cabin.ts';
import { type Relief, pictures } from './compartment.ts';
import { Blur, QUAD, type U, blended, opaque, target } from './gl.ts';
import * as glsl from './glsl.ts';
import { type Lens, SHOT, viewProjection } from './lens.ts';
import type { Light } from './load.ts';
import { type Frame, Live, type Thing } from './piece.ts';
import type { Shape } from './plans.ts';
import type { Cast } from './rehearsal.ts';
import { World } from './world.ts';

export interface Compartment {
  relief: Relief;
  pictures: Map<string, Texture>;
  card: Record<Shape, Texture>;
}

/** Metres from their resting place; `up`: how far the look goes up, CSS pixels. */
export interface Eyes { x: number; y: number; z: number; up?: number }

export function flakes(count: number, seed: number): InstancedBufferGeometry {
  const g = new InstancedBufferGeometry();
  // Its own copy of the square: whoever puts this geometry away takes the buffers along, and every other picture is drawn on that square too.
  g.setAttribute('position', QUAD.getAttribute('position').clone());
  g.setIndex(QUAD.getIndex()!.clone());
  const seeds = new Float32Array(count * 4);
  let a = seed;
  for (let i = 0; i < seeds.length; i++) {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    seeds[i] = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  g.setAttribute('aSeed', new InstancedBufferAttribute(seeds, 4));
  g.instanceCount = count;
  return g;
}

/** A new program for the graphics card, and something for it to draw. */
export interface Program { mesh: Mesh; /** Whether it is made. Where that cannot be told, its first go waits for it. */ ready(): boolean }

/** Volumes of falling snow: how many, seed, corner, size, flake, and where they stand among the things outside. */
const SNOW: [number, number, [number, number, number], [number, number, number], number, number][] = [
  [2600, 11, [-15, 0.6, -27], [30, 13, 13.5], 0.0125, 20],
  [420, 23, [-9, 0.7, -11.35], [18, 7, 1.7], 0.0105, 10.6],
  [760, 37, [-6.5, 0.6, -8.5], [13, 5.6, 5.0], 0.0082, 8.2],
  [60, 41, [-2.4, 1.3, -3.2], [4.8, 2.4, 1.75], 0.0052, 2.5],
];

export class Stage {
  readonly renderer: WebGLRenderer;
  readonly world = new World();
  readonly uniforms: U;
  private cabin: Cabin | null = null;
  private inside: Compartment | null = null;
  private ice: Texture | null = null;
  private readonly full = new Scene();
  private readonly screen = new Mesh(QUAD);
  private readonly camera = new Camera();
  private readonly outsideBlur = new Blur(4);
  private readonly bloomBlur = new Blur(5);
  private outsideTarget = target(1, 1);
  private viewTarget = target(1, 1);
  private readonly down: RawShaderMaterial;
  private readonly up: RawShaderMaterial;
  private readonly glass: RawShaderMaterial;
  private readonly grade: RawShaderMaterial;
  private readonly sky: RawShaderMaterial;
  private readonly snowfall: { mesh: Mesh; count: number }[] = [];
  private snowShare = 1;
  private readonly roof = new Vector3(1, -1, 0);
  private width = 1;
  private height = 1;
  lens: Lens | null = null;
  drawCalls = 0;
  private readonly nobody = new Scene();
  private readonly kept = new WeakSet<object>();
  /** Where a program draws for the first time: a picture of one pixel. */
  private readonly hall = new Scene();
  private readonly dot = target(1, 1);

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = LinearSRGBColorSpace;
    this.renderer.toneMapping = NoToneMapping;
    this.renderer.autoClear = false;
    this.renderer.sortObjects = false;
    this.renderer.info.autoReset = false;
    // To ask whether a program is right means to wait for it.
    this.renderer.debug.checkShaderErrors = import.meta.env.DEV;
    // Light is added up in numbers far above white. A card that cannot do that is not asked to.
    if (!['EXT_color_buffer_float', 'EXT_color_buffer_half_float'].some((name) => this.renderer.getContext().getExtension(name))) throw new Error('no picture of floats');
    this.world.built = (things) => { this.prepare(things); };
    const n = Array.from({ length: glsl.LAMPS });
    this.uniforms = {
      uViewProj: { value: new Matrix4() },
      uEye: { value: new Vector3(0, SHOT.eye, 0) },
      uFog: { value: new Vector3() },
      uFogMoon: { value: new Vector3() },
      uFogDensity: { value: new Vector3() },
      uMoonDir: { value: new Vector3(0.62, 0.74, -1.0).normalize() },
      uTime: { value: 0 },
      uOdo: { value: 0 },
      uOpen: { value: 0 },
      uPixel: { value: 1 },
      uSpeed: { value: 0 },
      uView: { value: new Vector2(1440, 900) },
      uScale: { value: 1 },
      uCentre: { value: new Vector2(720, 405) },
      uHead: { value: new Vector3() },
      uLamps: { value: n.map(() => new Vector4()) },
      uLampColour: { value: n.map(() => new Vector3()) },
      uLampCone: { value: n.map(() => new Vector4(0, 0, 0, -1)) },
      uFlakeSky: { value: new Vector3() },
      uScreenLens: { value: new Vector4(SHOT.f, SHOT.xc, SHOT.yc, SHOT.eye) },
      uFarLens: { value: new Vector4(SHOT.f, SHOT.xc, SHOT.yc, SHOT.eye) },
      uNear: { value: new Matrix4() },
    };
    const u = this.uniforms;
    this.sky = opaque(glsl.quadVertex, glsl.skyFragment, {
      uView: u.uView!, uLens: u.uFarLens!, uScale: u.uScale!, uCentre: u.uCentre!, uTime: u.uTime!, uLow: { value: new Vector3() }, uHigh: { value: new Vector3() }, uMoon: { value: new Vector2() }, uMoonPower: { value: 1 },
      uSun: { value: new Vector2() }, uGlow: { value: new Vector3() }, uSunPower: { value: 0 },
    });
    this.world.add(new Live(1000, QUAD, this.sky, () => true), ...this.snow(), this.mist(24.5, 22, 0.9, 7.5, 0.75), this.mist(15.2, 13, 0.5, 3.6, 0.5));
    this.down = opaque(glsl.quadVertex, glsl.downFragment, { tMap: { value: null }, uTexel: { value: new Vector2() } });
    this.up = opaque(glsl.quadVertex, glsl.upFragment, { tMap: { value: null }, tAdd: { value: null }, uTexel: { value: new Vector2() }, uMix: { value: 0.6 } });
    this.glass = opaque(glsl.quadVertex, glsl.glassFragment, {
      tOut: { value: null }, tSoft: { value: null }, tHaze: { value: null }, tFrost: { value: null },
      uView: u.uView!, uLens: u.uScreenLens!, uScale: u.uScale!, uCentre: u.uCentre!, uHead: u.uHead!, uTime: u.uTime!,
      uPane: { value: new Vector4() }, uPaneB: { value: new Vector4() }, uFrost: { value: 1 }, uMirror: { value: 1 },
    });
    this.grade = opaque(glsl.quadVertex, glsl.gradeFragment, { tMap: { value: null }, tBloom: { value: null }, uBloom: { value: 0.055 }, uExposure: { value: 1.866 }, uCorners: { value: 0.62 }, uTime: u.uTime!, uFade: { value: 1 }, uView: u.uView! });
    this.screen.frustumCulled = false;
    this.full.add(this.screen);
    this.prepare([this.down, this.up, this.glass, this.grade].map((material) => ({ mesh: new Mesh(QUAD, material) })));
  }

  /** Programs are made while what they draw is still far beyond the window, and none is ever thrown away: to make one takes longer than a frame has. Returns the new ones. */
  prepare(things: readonly { mesh: Mesh }[]): Program[] {
    const made: Program[] = [];
    for (const { mesh } of things) {
      this.renderer.compile(mesh, this.camera, this.nobody);
      for (const program of this.renderer.info.programs ?? []) {
        if (this.kept.has(program)) continue;
        this.kept.add(program);
        // A program is forgotten together with the last material of its kind. This one is never put away.
        const { vertexShader, fragmentShader, defines } = mesh.material as RawShaderMaterial;
        this.renderer.compile(new Mesh(QUAD, new RawShaderMaterial({ vertexShader, fragmentShader, defines })), this.camera, this.nobody);
        made.push({ mesh, ready: () => (program as unknown as { isReady(): boolean }).isReady() });
      }
    }
    return made;
  }

  /** A new program draws for the first time where nobody sees it: part of the work is put off until then. */
  rehearse({ mesh }: Program): void {
    // What it draws may stand in the country already, and nothing can stand in two places.
    const twin = new Mesh(mesh.geometry, mesh.material);
    twin.frustumCulled = twin.matrixAutoUpdate = false;
    this.hall.add(twin);
    this.renderer.setRenderTarget(this.dot);
    this.renderer.render(this.hall, this.camera);
    this.hall.clear();
  }

  /** The same sky once more, before what lies far back: behind a screen of trees one country goes and another comes. `share`: how much of it is there. */
  sheet(key: number, share: (f: Frame, x: number) => number): Thing {
    return new Live(key, QUAD, blended(glsl.quadVertex, glsl.skyFragment, { ...this.sky.uniforms, uShow: { value: 0 } }, { SHEET: '' }), (f, x, own) => {
      const show = share(f, x);
      own.uShow!.value = show;
      return show > 0.004;
    });
  }

  /** What anything that hangs in the air of the country needs. */
  air(): U {
    const u = this.uniforms;
    return { uViewProj: u.uViewProj!, uEye: u.uEye!, uFog: u.uFog!, uFogMoon: u.uFogMoon!, uFogDensity: u.uFogDensity!, uMoonDir: u.uMoonDir!, uTime: u.uTime!, uOdo: u.uOdo! };
  }

  /** Where the sun stands now: tangents to the right and up. */
  get sunAt(): Vector2 { return this.sky.uniforms.uSun!.value as Vector2; }

  lit(): U {
    const u = this.uniforms;
    return { uLamps: u.uLamps!, uLampColour: u.uLampColour!, uLampCone: u.uLampCone!, uFlakeSky: u.uFlakeSky! };
  }

  private snow(): Thing[] {
    const u = this.uniforms;
    return SNOW.map(([count, seed, min, size, flake, key]) => {
      const m = blended(glsl.flakeVertex, glsl.flakeFragment, {
        ...this.air(), ...this.lit(), uPixel: u.uPixel!, uSpeed: u.uSpeed!, uLens: u.uFarLens!, uShift: { value: 0 },
        uBoxMin: { value: new Vector3(...min) }, uBox: { value: new Vector3(...size) }, uSize: { value: flake }, uGain: { value: 1 }, uRoof: { value: this.roof },
      });
      const thing = new Live(key, flakes(count, seed), m, (f, _x, own) => { own.uShift!.value = ((f.at % size[0]) + size[0]) % size[0]; return this.snowShare > 0; });
      this.snowfall.push({ mesh: thing.mesh, count });
      return thing;
    });
  }

  private mist(depth: number, half: number, foot: number, height: number, amount: number): Thing {
    return new Live(depth, QUAD, blended(glsl.mistVertex, glsl.mistFragment, {
      ...this.lit(), uViewProj: this.uniforms.uViewProj!, uEye: this.uniforms.uEye!, uTime: this.uniforms.uTime!, uOdo: this.uniforms.uOdo!,
      uSheet: { value: new Vector4(-depth, half, foot, height) }, uAmount: { value: amount }, uTint: { value: new Vector3() },
    }), (f, _x, own) => {
      (own.uSheet!.value as Vector4).y = Math.max(half, f.half * depth * 1.15);
      own.uAmount!.value = amount * this.now.mist;
      (own.uTint!.value as Vector3).set(...this.now.mistTint);
      return this.now.mist > 0.01;
    });
  }

  private now: Air = { mist: 1, mistTint: [0, 0, 0] } as unknown as Air;

  private compartment(shape: Shape, { relief, pictures, card }: Compartment): Cabin {
    const u = this.uniforms;
    return new Cabin(shape, relief, pictures, card[shape], { near: u.uNear!, far: u.uViewProj!, time: u.uTime! });
  }

  /** The compartment while its pictures are still on their way: any others will do to make its programs. */
  sketch(shape: Shape, relief: Relief, card: Compartment['card']): Cast {
    const blank = new Texture();
    const cabin = this.compartment(shape, { relief, card, pictures: new Map(pictures(relief.parts, shape, true).map(([name]) => [name, blank])) });
    return (cabin.scene.children as Mesh[]).map((mesh, i) => ({ mesh, dispose: () => { if (!i) cabin.dispose(); } }));
  }

  /** The compartment came, or another one is needed. */
  furnish(inside: Compartment): void { this.inside = inside; if (this.lens) this.fitCabin(this.lens); }

  /** No compartment: the ice alone, as large as the picture. */
  glaze(ice: Texture): void { this.ice = ice; if (this.lens) this.fitCabin(this.lens); }

  /** The graphics card lost everything. The compartment is put together anew from what comes back. */
  lose(): void {
    this.cabin?.dispose();
    this.cabin = this.inside = this.ice = null;
  }

  private fitCabin(lens: Lens): void {
    if (this.ice) {
      const k = 1.12 / (lens.f * lens.scale);
      this.glass.uniforms.uPane!.value.set(((this.width / 2 - lens.cx) * k), SHOT.eye - (this.height / 2 - lens.cy) * k, (this.width / 2) * k, (this.height / 2) * k);
      this.glass.uniforms.uPaneB!.value.set(0.0001, 0.05, 0, 0.2);
      this.glass.uniforms.tFrost!.value = this.ice;
    }
    if (!this.inside) return;
    const shape: Shape = lens.tall ? 'tall' : 'wide';
    if (!this.inside.pictures.has(`${shape}_frost`)) return;
    if (this.cabin?.shape !== shape) {
      this.cabin?.dispose();
      this.cabin = this.compartment(shape, this.inside);
    }
    this.cabin.fit(lens);
    const { pane, corner, frost, mirror } = this.cabin.plan;
    this.glass.uniforms.uPane!.value.set(pane[0], pane[1], pane[2] + (lens.spread / (lens.tall ? 780 : SHOT.f)) * 1.12, pane[3]);
    this.glass.uniforms.uPaneB!.value.set(corner, frost, ...mirror);
    this.glass.uniforms.tFrost!.value = this.inside.pictures.get(`${shape}_frost`) ?? null;
  }

  /** CSS size, and how many real pixels one CSS pixel gets. */
  resize(w: number, h: number, ratio: number, lens: Lens): void {
    this.lens = lens;
    this.width = w;
    this.height = h;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    const pw = Math.round(w * ratio);
    const ph = Math.round(h * ratio);
    this.outsideTarget.dispose();
    this.viewTarget.dispose();
    this.outsideTarget = target(pw, ph);
    this.viewTarget = target(pw, ph);
    this.outsideBlur.resize(pw, ph);
    this.bloomBlur.resize(pw, ph);
    const u = this.uniforms;
    u.uView!.value.set(w, h);
    u.uScale!.value = lens.scale;
    u.uCentre!.value.set(lens.cx, lens.cy);
    u.uPixel!.value = lens.scale * ratio;
    u.uScreenLens!.value.set(lens.f, SHOT.xc, SHOT.yc, SHOT.eye);
    u.uFarLens!.value.set(lens.far, SHOT.xc, SHOT.yc, SHOT.eye);
    this.fitCabin(lens);
  }

  /** Half of what the window shows, as a tangent, with room for the head. */
  half(): number { const l = this.lens!; return this.width / 2 / l.scale / l.far + 0.02; }

  /** Upper left corner of the clear glass, CSS pixels: the words stand from there on. */
  corner(): { x: number; y: number; w: number; h: number } {
    const p = this.glass.uniforms.uPane!.value as Vector4;
    const lens = this.lens!;
    const k = (lens.f * lens.scale) / 1.12;
    return { x: lens.cx + (p.x - p.z) * k, y: lens.cy - (p.y + p.w - SHOT.eye) * k, w: 2 * p.z * k, h: 2 * p.w * k };
  }

  private pass(material: RawShaderMaterial, to: WebGLRenderTarget | null): void {
    this.screen.material = material;
    this.renderer.setRenderTarget(to);
    this.renderer.render(this.full, this.camera);
  }

  private ladder(blur: Blur, from: Texture, spread: number): void {
    let map = from;
    let w = this.outsideTarget.width;
    let h = this.outsideTarget.height;
    for (const t of blur.down) {
      this.down.uniforms.tMap!.value = map;
      this.down.uniforms.uTexel!.value.set(1 / w, 1 / h);
      this.pass(this.down, t);
      map = t.texture;
      w = t.width;
      h = t.height;
    }
    for (let i = blur.up.length - 1; i >= 0; i--) {
      const to = blur.up[i]!;
      this.up.uniforms.tMap!.value = map;
      this.up.uniforms.tAdd!.value = blur.down[i]!.texture;
      this.up.uniforms.uTexel!.value.set(0.5 / w, 0.5 / h);
      this.up.uniforms.uMix!.value = spread;
      this.pass(this.up, to);
      map = to.texture;
      w = to.width;
      h = to.height;
    }
  }

  /** `at`: where the carriage is. `lights`: what the hour does not know, such as the colour of a signal. */
  draw(at: number, speed: number, time: number, head: Eyes, o: { calm: boolean; fade: number; light?: Partial<Record<Light, RGB>>; near?: number; /** Light that comes in from something that stands or passes close by. */ glow?: RGB; /** How much of our lamp the glass shows. */ mirror?: number; /** Metres the card is below its place, and how much of the table it leaves bare. */ card?: [below: number, bare: number]; /** Nobody has seen this country yet: see `Frame`. */ dark?: boolean }): void {
    if (!this.lens) return;
    const lens = head.up ? { ...this.lens, cy: this.lens.cy + head.up } : this.lens;
    const u = this.uniforms;
    u.uCentre!.value.y = lens.cy;
    const air = this.world.air(at);
    this.now = air;
    const y = SHOT.eye + head.y;
    viewProjection(u.uViewProj!.value, lens, this.width, this.height, head.x, y, head.z);
    u.uEye!.value.set(head.x, y, head.z);
    u.uHead!.value.set(head.x, head.y, head.z);
    u.uTime!.value = time;
    u.uOdo!.value = at;
    u.uOpen!.value = this.world.open(at);
    u.uSpeed!.value = speed;
    u.uFog!.value.set(...air.fog);
    u.uFogMoon!.value.set(...air.moonFog);
    u.uFogDensity!.value.set(...air.density);
    u.uFlakeSky!.value.set(...air.flakes);
    this.sky.uniforms.uLow!.value.set(...air.low);
    this.sky.uniforms.uHigh!.value.set(...air.high);
    this.sky.uniforms.uMoon!.value.set(...air.moon);
    this.sky.uniforms.uMoonPower!.value = air.moonPower;
    this.sky.uniforms.uSun!.value.set(...air.sunAt);
    this.sky.uniforms.uGlow!.value.set(...air.glow);
    this.sky.uniforms.uSunPower!.value = air.sunPower;
    u.uMoonDir!.value.set(...air.toward).normalize();
    // Flames breathe; electric lamps do not.
    const flame = o.calm ? 1 : 0.92 + 0.10 * Math.sin(time * 7.3) * Math.sin(time * 3.1 + 1) + 0.05 * Math.sin(time * 17.7);
    const frame: Frame = {
      at, speed, time, calm: o.calm, half: this.half(), open: u.uOpen!.value, dark: !!o.dark,
      light: { cold: [air.cold, air.cold, air.cold], warm: [1, 1, 1], lantern: [flame, flame, flame], train: [0.85 * air.lamp, 0.85 * air.lamp, 0.85 * air.lamp], signal: [1, 0.06, 0.03], day: air.day, sun: air.sun, moon: [0.86 * air.moonPower, 0.95 * air.moonPower, air.moonPower], ...o.light },
    };
    this.roof.set(...this.world.roof(at));
    for (const { mesh, count } of this.snowfall) (mesh.geometry as InstancedBufferGeometry).instanceCount = Math.round(count * this.snowShare * air.snow);
    this.world.update(frame);
    // Some lamps are carried: where they are is known once everything has moved.
    const lamps = u.uLamps!.value as Vector4[];
    const colours = u.uLampColour!.value as Vector3[];
    const cones = u.uLampCone!.value as Vector4[];
    // The last lamp is our own windows.
    this.world.lamps(at, glsl.LAMPS - 1, (i, lamp, x) => {
      if (!lamp) { lamps[i]!.set(0, 0, 50, 0); return; }
      lamps[i]!.set(x, lamp.at[1], lamp.at[2], lamp.power);
      colours[i]!.set(...lamp.colour);
      const c = lamp.cone;
      const k = Math.hypot(c[0], c[1], c[2]) || 1;
      cones[i]!.set(c[0] / k, c[1] / k, c[2] / k, c[3]);
    });
    const own = glsl.LAMPS - 1;
    lamps[own]!.set(0.4, 3.3, 0.2, 0.55 * air.lamp);
    colours[own]!.set(1, 0.7, 0.42);
    cones[own]!.set(0, -0.33, -0.944, 0.1);

    this.renderer.info.reset();
    this.renderer.setRenderTarget(this.outsideTarget);
    this.renderer.render(this.world.scene, this.camera);
    this.ladder(this.outsideBlur, this.outsideTarget.texture, 0.5);
    this.glass.uniforms.tOut!.value = this.outsideTarget.texture;
    this.glass.uniforms.tSoft!.value = this.outsideBlur.up[1]!.texture;
    this.glass.uniforms.tHaze!.value = this.outsideBlur.down[3]!.texture;
    this.glass.uniforms.uFrost!.value = air.frost;
    this.glass.uniforms.uMirror!.value = air.lamp * air.mirror * (o.mirror ?? 1);
    this.pass(this.glass, this.viewTarget);
    if (this.cabin) {
      [this.cabin.card.value, this.cabin.bare.value] = o.card ?? [0, 0];
      viewProjection(u.uNear!.value, lens, this.width, this.height, head.x, y, head.z, true);
      this.cabin.light(air.lamp, air.window.map((v, i) => v * (o.near ?? 1) + (o.glow?.[i] ?? 0)) as RGB, this.outsideBlur.up[0]!.texture);
      this.renderer.setRenderTarget(this.viewTarget);
      this.renderer.render(this.cabin.scene, this.camera);
    }
    this.ladder(this.bloomBlur, this.viewTarget.texture, 0.62);
    this.grade.uniforms.tMap!.value = this.viewTarget.texture;
    this.grade.uniforms.tBloom!.value = this.bloomBlur.up[0]!.texture;
    this.grade.uniforms.uFade!.value = o.fade;
    this.grade.uniforms.uExposure!.value = air.exposure;
    this.grade.uniforms.uBloom!.value = air.bloom;
    this.grade.uniforms.uCorners!.value = air.corners;
    this.pass(this.grade, null);
    this.drawCalls = this.renderer.info.render.calls;
  }

  setSnow(share: number): void { this.snowShare = share; }

  dispose(): void {
    this.world.clear();
    this.renderer.dispose();
  }
}

/** Turns about a point in the picture's own plane. */
export function turn(out: Matrix4, about: Vector3, angle: number): void {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  out.set(c, -s, 0, about.x - c * about.x + s * about.y, s, c, 0, about.y - s * about.x - c * about.y, 0, 0, 1, 0, 0, 0, 0, 1);
}

export type { BufferGeometry };
