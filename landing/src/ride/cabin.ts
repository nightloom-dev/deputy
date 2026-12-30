/** The compartment: frame, curtains, table, tea, book and your card. It rides with the eyes; only the head moves against it. */
import { type IUniform, Matrix3, type Matrix4, Mesh, type RawShaderMaterial, Scene, type Texture, Vector2, Vector3, Vector4 } from 'three';
import { QUAD, blended, reliefGeometry } from './gl.ts';
import * as glsl from './glsl.ts';
import { type Lens, SHOT, SHOT_TALL } from './lens.ts';
import type { RGB } from './air.ts';
import type { Relief } from './compartment.ts';
import { PLANS, type Plan, type Shape } from './plans.ts';

export class Cabin {
  readonly scene = new Scene();
  readonly plan: Plan;
  private readonly spread: IUniform<number> = { value: 0 };
  private readonly steam: RawShaderMaterial;
  private readonly outside: IUniform<Vector3> = { value: new Vector3(1, 1, 1) };
  private readonly lamp: IUniform<number> = { value: 1 };
  private readonly day: IUniform<number> = { value: 0 };
  private readonly steamSpread: Vector4;
  private readonly soft: IUniform<Texture | null>;
  readonly shape: Shape;
  /** How far below its place the card is, metres: another one is laid there while nobody sees it. */
  readonly card: IUniform<number> = { value: 0 };
  /** How much of the card's shadow and of its image in the polish is gone from the table. */
  readonly bare: IUniform<number> = { value: 0 };

  constructor(shape: Shape, relief: Relief, pictures: Map<string, Texture>, card: Texture, shared: { near: IUniform<Matrix4>; far: IUniform<Matrix4>; time: IUniform<number> }) {
    this.shape = shape;
    this.plan = PLANS[shape];
    const shot = shape === 'wide' ? SHOT : SHOT_TALL;
    const lens = { value: new Vector4(shot.f, shot.xc, shot.yc, shot.eye) };
    this.soft = { value: null };
    this.steamSpread = new Vector4(...this.plan.steam);
    this.steam = blended(glsl.steamVertex, glsl.steamFragment, { uViewProj: shared.near, uTime: shared.time, uCup: { value: this.steamSpread }, uColour: { value: new Vector3(0.075, 0.066, 0.055) } });
    for (const [name, cuts, lamp, byDay = [1, 1, 1]] of this.plan.parts) {
      const part = relief.parts[`${shape}_${name}`];
      const map = (light: string): Texture | null => pictures.get(`${shape}_${name}.${light}`) ?? null;
      if (!part || !map('cabin')) continue;
      const [x0, y0, x1, y1] = part.rect;
      const defines: Record<string, string> = {};
      if (part.words) defines.WORDS = '';
      if (map('refract')) defines.REFRACT = '';
      const material = blended(glsl.cabinVertex, glsl.cabinFragment, {
        uViewProj: shared.near, uLens: lens, uRect: { value: new Vector4(x0, y0, x1 - x0, y1 - y0) }, uCuts: { value: cuts }, uSpread: this.spread,
        tCabin: { value: map('cabin') }, tOutside: { value: map('outside') }, uTop: { value: new Vector2(part.top.cabin ?? 1, part.top.outside ?? 1) },
        uLower: name === 'card' ? this.card : { value: 0 }, uShow: name === 'bare' ? this.bare : { value: 1 },
        uLamp: { value: typeof lamp === 'number' ? new Vector3(lamp, lamp, lamp) : new Vector3(...lamp) }, uOutside: this.outside, uOwn: this.lamp,
        uDay: this.day, uByDay: { value: new Vector3(...byDay) },
        ...(part.words && { tWords: { value: card }, uWords: { value: new Matrix3().fromArray(part.words).transpose() } }),
        ...(map('refract') && { tRefract: { value: map('refract') }, tTint: { value: map('tint') }, tSoft: this.soft, uFar: shared.far }),
      }, defines);
      const mesh = new Mesh(reliefGeometry(part), material);
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      if (name === 'tea') {
        const steam = new Mesh(QUAD, this.steam);
        steam.frustumCulled = false;
        this.scene.add(steam);
      }
    }
  }

  fit(lens: Lens): void {
    this.spread.value = lens.spread;
    const f = this.shape === 'wide' ? SHOT.f : SHOT_TALL.f;
    // The tea goes left with the card on a wide window and stays put on a tall one.
    this.steamSpread.x = this.plan.steam[0] - (this.shape === 'wide' ? (lens.spread / f) * -this.plan.steam[2] : 0);
  }

  /** Our own lamp, and what comes in through the window now. */
  light(lamp: number, outside: RGB, soft: Texture): void {
    this.outside.value.set(...outside);
    // A moonlit night brings in 1, thick fog at daybreak 7, the sun 34.
    this.day.value = Math.min(1, Math.max(0, (outside[1] - 2) / 10));
    this.lamp.value = lamp;
    this.soft.value = soft;
  }

  dispose(): void {
    this.scene.traverse((o) => {
      if (o instanceof Mesh) {
        (o.material as RawShaderMaterial).dispose();
        if (o.geometry !== QUAD) o.geometry.dispose();
      }
    });
  }
}
