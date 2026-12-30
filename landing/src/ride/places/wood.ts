/** The wood between the stops: two stretches of ground that take turns, trees on them, and rows of trees far back. */
import { Matrix4 } from 'three';
import type { Air } from '../air.ts';
import { NIGHT, type RGB } from '../air.ts';
import type { Kit } from '../load.ts';
import { Belt, type Frame, Piece, type Thing } from '../piece.ts';
import type { Stage } from '../stage.ts';
import type { Spec } from '../world.ts';

/** Metres from the window at which the single trees stood for their picture. */
const TREE = 14;

/** Seen from its other side a tree is another tree. Only where the light has no side of its own. */
const OTHER = new Matrix4().makeScale(-1, 1, 1);

/** Trees out of the kit, put where a list says: kind, metres from the mark, from the window, lift, size (below nothing: seen from its other side). `sink`: metres of each kind that go under in the mist. */
export function grow(stage: Stage, kit: Kit, list: number[][], sink?: readonly number[]): Thing[] {
  return list.map(([kind, x, d, y, size], i) => {
    const k = Math.abs(size!);
    return new Piece(kit, kit.part(`tree${kind}`), stage.uniforms, {
      key: d! + i * 1e-3, x: x!, y: y!, z: TREE * k - d!, scale: k, sway: 0.00016 / k, phase: x! * 2.4 + d!, ...(sink && { sink: sink[kind!]! }), ...(size! < 0 && { move: OTHER }),
    });
  });
}

/** Open snow under an even sky against the same snow in moonlight. */
const SKY: RGB = [9.6, 6.8, 5.4];
const lit: RGB = [0, 0, 0];
/**
 * Some country was taken by moonlight only, some by the light of the sky only. Where one goes over into the other their
 * snow must be equally bright whatever the hour is, so each takes the other's light for its own.
 */
export const moonlit = ({ light: { cold, day } }: Frame): RGB => { for (const i of [0, 1, 2] as const) lit[i] = cold[i] + day[i] * SKY[i]; return lit; };
export const skylit = ({ light: { cold, day } }: Frame): RGB => { for (const i of [0, 1, 2] as const) lit[i] = day[i] + cold[i] / SKY[i]; return lit; };

/** Its last row stands 62 metres away and ends softly, five metres behind it: so much longer than the ground one sees that there is a wood. */
export const BACK: NonNullable<Spec['far']> = { left: [[-17, 62]], right: [[17, 62]] };

export function wood(stage: Stage, kit: Kit, air: Air = NIGHT): Spec[] {
  return ['wa', 'wb'].map((name) => ({
    name, left: 12, right: 12, air, country: 'wood', far: BACK,
    ready: () => kit.has(['go']),
    build: () => [
      new Piece(kit, kit.part(`${name}_field`), stage.uniforms, { key: 100.02 }),
      new Piece(kit, kit.part(`${name}_bank`), stage.uniforms, { key: 7.52, glint: true }),
      ...grow(stage, kit, kit.things[name]!),
    ],
  }));
}

/** Rows far back: they stand behind the halts in the wood as well. Name, how often it repeats, painter's place. */
const ROWS: [string, number, number][] = [['b3', 120, 90], ['b2', 84, 80], ['b1', 60, 70]];

export function rows(stage: Stage, kit: Kit): Thing[] {
  return ROWS.flatMap(([name, wide, key]) => ([0, 1] as const).map((side) => new Belt(kit, kit.part(name), stage.uniforms, {
    key: key + side * 0.01, wide, side, soft: 5, reach: (at) => stage.world.reach('wood', at),
  })));
}
