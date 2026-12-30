/** 05:40. Fog so thick that only the path beside the line is left. He walks it with a lantern, and the train keeps to his pace. */
import { Vector4 } from 'three';
import { type Air, NIGHT, type RGB } from '../air.ts';
import type { Kit } from '../load.ts';
import { Piece, type PieceOptions, type Thing } from '../piece.ts';
import type { Stage } from '../stage.ts';
import type { Spec } from '../world.ts';
import { grow, skylit } from './wood.ts';

/** Metres from the window at which he walks. */
export const PATH = 8.5;
/** And at which the tufts of grass stood for their picture. */
const TUFT = 7.9;
/** The kinds of things in the lists: tufts of grass 0 to 3, the stone, the pole. */
const KINDS = ['tuft0', 'tuft1', 'tuft2', 'tuft3', 'stone', 'pole'] as const;

/** Metres over the snow in which each kind of tree goes under in the mist. The small ones stand close by: their feet are on the snow. */
const UNDER = [2.9, 3.2, 2.4, 2.1, 3.0, 1.1, 0.4, 0.22] as const;

const MILK: RGB = [0.60, 0.675, 0.65];
export const FOG: Air = {
  ...NIGHT, fog: MILK, moonFog: [0, 0, 0], density: [0.024, 14, 0.105], low: MILK, high: [0.53, 0.61, 0.60], moonPower: 0,
  // Its trees come out of the wood's kit, taken by moonlight: a little of that makes shadows of them.
  cold: 0.30, day: [1.045, 1.157, 1.134], sun: [0, 0, 0], exposure: 1.62, bloom: 0.07, snow: 0.22, flakes: [0.50, 0.56, 0.54], mist: 0.8, mistTint: [0.62, 0.695, 0.67],
  lamp: 0.62, window: [6.4, 7.0, 6.7], mirror: 0.5, frost: 0.85,
};
/** The last of the wood before it: the night goes grey. */
export const EDGE: Air = {
  ...NIGHT, fog: [0.10, 0.128, 0.128], moonFog: [0.01, 0.014, 0.014], density: [0.022, 11, 0.085], low: [0.10, 0.128, 0.128], high: [0.055, 0.076, 0.080], moonPower: 0.1,
  cold: 0.8, exposure: 1.8, snow: 0.5, flakes: [0.09, 0.11, 0.11], mistTint: [0.11, 0.138, 0.138], lamp: 0.9, window: [1.9, 2.1, 2.0],
};

export function fog(stage: Stage, kit: Kit, trees: Kit, air: Air = FOG): Spec[] {
  return ['fa', 'fb'].map((name) => ({
    name, left: 12, right: 12, air, country: 'fog',
    ready: () => kit.has(['go']) && trees.has(['go']),
    build(): Thing[] {
      const make = (part: string, o: PieceOptions): Piece => new Piece(kit, kit.part(part), stage.uniforms, o);
      // The fence goes on as long as the fog does, and melts into it at both ends.
      const keep = new Vector4(-1e6, 1e6, 3.5, 0);
      const fence = make(`${name}_fence`, { key: 10.4, keep });
      return [
        make(`${name}_field`, { key: 100.02, light: { day: skylit } }),
        // Nothing here stands behind the ridge the plough left, so it is ground like the rest: his boots and his light come on top of it.
        make(`${name}_bank`, { key: 100.01, glint: true, light: { day: skylit } }),
        {
          key: fence.key, mesh: fence.mesh, dispose: () => fence.dispose(),
          update(f, mark) {
            const reach = stage.world.reach('fog', f.at);
            keep.set((reach?.[0] ?? -1e6) + 5 - f.at, (reach?.[1] ?? 1e6) - 5 - f.at, 3.5, 0);
            return fence.update(f, mark);
          },
        },
        ...(kit.things[name] ?? []).map(([kind, x, d, y, k], i) => {
          const stood = kind === 4 ? 9.0 : kind === 5 ? 12.4 : TUFT;
          return make(KINDS[kind!]!, { key: d! + i * 1e-3, x: x!, y: y!, z: stood * k! - d!, scale: k! });
        }),
        ...grow(stage, trees, kit.things[`${name}_trees`] ?? [], UNDER),
      ];
    },
  }));
}
