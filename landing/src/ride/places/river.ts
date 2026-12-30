/** An iron bridge over a frozen river: the ice lies seven metres below in the moonlight, and somebody fishes there at midnight. */
import { Vector4 } from 'three';
import type { Air } from '../air.ts';
import { halo } from '../live.ts';
import type { Kit } from '../load.ts';
import { type Frame, Piece, type PieceOptions } from '../piece.ts';
import type { Stage } from '../stage.ts';
import type { Lamp, River, Spec } from '../world.ts';
import { FAR_ON, stand } from './fields.ts';
import { grow } from './wood.ts';

/** Metres from the mark to either end. The plates of the fields count in steps of 32 metres, so this is three of them. */
export const HALF = 48;
/** The river runs away from us right under the moon. */
const RIVER: River = { x: -4, lean: 0.28, left: -33.6, right: 30.2 };
/** Where the iron begins and ends, and from post to post. */
const [WEST, EAST, BAY] = [-36, 28, 8];
/** The outermost trees up the river: seen before the block itself, and longer (`seen` in river.py keeps to it). */
export const OUTMOST: NonNullable<Spec['far']> = { left: [[-9.6, 178], [-46, 73]], right: [[83.5, 180]] };
/** The moonlight that comes in through the window comes in between the posts two metres further on. */
const ASIDE = 1.96;

const every = (from: number, to: number): number[] => Array.from({ length: Math.round((to - from) / BAY) + 1 }, (_, i) => from + i * BAY);
/** Whether something stands below the land on the slope to the river: metres from the mark, and from the window. */
const down = ([, x, d]: number[]): boolean => { const q = x! - RIVER.x - RIVER.lean * d!; return q > RIVER.left && q < RIVER.right; };
/** The painter's place of what lies up the river, all of it behind the fields: by its distance. */
const upriver = (d: number): number => 100.04 + d * 1e-4;
/** Metres to the nearest of the things that stand a bay apart, one of them here. */
const off = (x: number, here: number): number => { const n = (x - here) / BAY; return (n - Math.round(n)) * BAY; };

/** A post takes a fifth of the moonlight in the compartment for a moment, the crossing between two of them a little. */
function shade(x: number): number {
  const at = x + ASIDE;
  if (at < WEST + 2 || at > EAST - 2) return 1;
  return 1 - 0.2 * Math.exp(-((off(at, WEST) / 0.55) ** 2)) - 0.1 * Math.exp(-((off(at, WEST + BAY / 2) / 0.8) ** 2));
}

/** A row of the woods far up the river. It is seen as long as the rows far back are. */
class Row extends Piece {
  private readonly bounds: Vector4;
  private readonly line: (at: number) => [number, number] | null;
  constructor(stage: Stage, kit: Kit, country: string, name: string) {
    const bounds = new Vector4(0, 0, 12, 0);
    super(kit, kit.part(name), stage.uniforms, { key: upriver(kit.part(name).near), lean: RIVER.lean, keep: bounds });
    this.bounds = bounds;
    this.line = (at) => stage.world.reach(country, at);
  }
  override update(f: Frame, mark: number, near?: number): boolean {
    const r = this.line(f.at);
    if (!r) return false;
    this.bounds.x = r[0] - FAR_ON - f.at;
    this.bounds.y = r[1] + FAR_ON - f.at;
    return super.update(f, mark, near);
  }
}

/** The hand rail and the boards go on behind the pillars at both ends: the piece of one more bay, as far as nobody sees where it stops. */
class Rail extends Piece {
  private readonly bounds: Vector4;
  private readonly ends: [from: number, to: number];
  constructor(stage: Stage, kit: Kit, x: number, ends: [from: number, to: number]) {
    const bounds = new Vector4(0, 0, 0.02, 0);
    super(kit, kit.part('tw'), stage.uniforms, { key: 8.1, x, spill: 0.3, keep: bounds });
    this.bounds = bounds;
    this.ends = ends;
  }
  override update(f: Frame, mark: number): boolean {
    this.bounds.x = mark + this.ends[0] - f.at;
    this.bounds.y = mark + this.ends[1] - f.at;
    return super.update(f, mark);
  }
}

/** `country`: the kit of the fields around it, `trees`: the wood's; `air`: the hour there. */
export function river(stage: Stage, kit: Kit, country: Kit, trees: Kit, air: Air): Spec {
  const flicker = (f: Frame): number => (f.calm ? 1 : 0.94 + 0.06 * Math.sin(f.time * 7.7) * Math.sin(f.time * 2.9 + 1));
  const flame: PieceOptions['light'] = { warm: (f) => { const v = flicker(f); return [v, v, v]; } };
  return {
    name: 'river', left: HALF, right: HALF, air, country: country.name, river: RIVER, shade,
    far: OUTMOST,
    ready: () => [kit, country, trees].every((k) => k.has(['go'])),
    build: () => {
      const { uniforms } = stage;
      const piece = (name: string, key: number, more: Partial<PieceOptions> = {}): Piece => new Piece(kit, kit.part(name), uniforms, { key, ...more });
      const iron = (name: string, x: number, key: number): Piece => piece(name, key, { x, spill: 0.3 });
      const [x, y, d] = kit.things.river_fire![0]!;
      const lantern: Lamp = { at: [x!, y!, -d!], power: 1, colour: [1, 0.56, 0.22], cone: [0, 0, 1, -1] };
      return [
        // The valley is painted as far as the river's bend, and once more what lies behind that; its left bank there as one sees it from farther along the line.
        piece('valley_far', upriver(200), { lean: RIVER.lean, path: true }), piece('valley_left', upriver(145), { lean: -0.1 }), piece('valley', upriver(112), { lean: RIVER.lean, path: true }),
        ...[...kit.parts.keys()].filter((name) => name.startsWith('rwood')).map((name) => new Row(stage, kit, country.name, name)),
        piece('cabin', 100.045, { x: kit.things.river_cabin![0]![0]! }),
        ...['rl', 'rr'].flatMap((name) => [piece(`${name}_field`, 100.03), piece(`${name}_bank`, 7.53, { glint: true })]),
        ...stand(stage, country, kit.things.river!.filter((at) => !down(at))),
        // What stands on the slopes is hidden by the land above them.
        ...stand(stage, country, kit.things.river!.filter(down), undefined, (d) => upriver(d) - 2e-3),
        ...grow(stage, trees, kit.things.river_wood!),
        ...(['boat', 'jetty', 'fisher'] as const).map((name) => { const [at, far] = kit.things[`river_${name}`]![0]!; return piece(name, far!, { x: at!, ...(name === 'fisher' && { light: flame }) }); }),
        halo(stage, 41, lantern, { halo: 1.1, core: 0.05, size: [2.6, 2.6], shift: [0, 0], floor: y! - 0.5 }, flicker),
        ...every(WEST + BAY / 2, EAST - BAY / 2).map((at) => iron('tw', at, 8.1)),
        new Rail(stage, kit, WEST - BAY / 2, [WEST - 0.55, WEST]), new Rail(stage, kit, EAST + BAY / 2, [EAST, EAST + 0.55]),
        iron('te_b', WEST, 7.27), iron('tz_b', EAST, 7.27), ...every(WEST + 2 * BAY, EAST - 2 * BAY).map((at) => iron('tm_b', at, 7.27)),
        iron('te_f', WEST, 6.86), iron('tz_f', EAST, 6.86), ...every(WEST + 2 * BAY, EAST - 2 * BAY).map((at) => iron('tm_f', at, 6.86)),
      ];
    },
  };
}
