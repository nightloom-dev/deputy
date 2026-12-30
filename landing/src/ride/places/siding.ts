/** 03:50. A push cannot be taken back, so what the branch line brings waits behind the barrier till morning. */
import { Matrix4, Vector3, type Texture } from 'three';
import { type Air, NIGHT, type RGB } from '../air.ts';
import { type Doing, type Heads, Lantern, deputy } from '../figure.ts';
import type { Kit } from '../load.ts';
import { type Glow, breath, halo, powder } from '../live.ts';
import { Piece, type PieceOptions, type Thing } from '../piece.ts';
import type { Stage } from '../stage.ts';
import { grow } from './wood.ts';
import type { Lamp, Spec } from '../world.ts';

export interface SidingState extends Doing {
  /** The plate under the board: 0 behind it, 1 hanging. */
  plate: number;
  /** The yellow lantern: how bright. */
  lit: number;
  /** Seconds since the plate hit its stop. */
  shaken: readonly number[];
}

const over = (x: number): Lamp & Glow => ({ at: [x, 3.60, -8.08], power: 0.95, colour: [1, 0.78, 0.54], cone: [0, -1, 0.12, 0.30], halo: 0.045, core: 0.055, size: [1.5, 1.4], shift: [0, -0.6] });
const LAMPS = [over(-0.217), over(1.623)];

/** Far to near: how far away each layer counts as being. Trees stand by their own distance. */
const KEYS: Record<string, number> = {
  ground: 100, tree6: 24.5, tree14: 24, tree5: 21, tree1: 20.8, tree7: 20.6, tree3: 20.4, tree9: 18.8, tree13: 18.4, tree2: 17.9, tree4: 16.3, tree8: 15.4, tree10: 14.8, tree12: 13.7, tree11: 12.8,
  extras: 12, wagon: 11.5, plate: 8.9, lever: 8.85, sign: 8.8, signlamps: 8.7, boom: 7.5, handlamp: 7.39, bank: 7.2,
};

const W = 3.16 * (8.6 / 9.6);
/** The board hangs higher here: the barrier passes under it. */
const HIGH = 2.67;
const FACE: [number, number, number, number] = [0.703 - W / 2, HIGH - 0.7325, W, 1.465];
const PLATE: [number, number, number, number] = [0.703 - 0.95, HIGH - 0.7547 - 0.13 - 0.42, 1.9, 0.42];
/** The hook on the barrier. */
const HANDLE = new Vector3(-1.72, 1.262, -7.385);
/** The deputy behind it, his hand while it reaches over, and the lantern before that. */
const HIM = 7.85;
const HAND = 7.45;
const BEHIND = 7.6;
const SNOW = 0.395;
const HEADS: Heads = [[-3.6, 7], [-1.7, 6], [0, 3], [1.4, 4], [2.8, 5]];
/** His pictures: the lantern is above the barrier, his hand comes over it, the lantern hangs, and he stands again. */
const ABOVE = 5.5;
const OVER = 8;
const HOOKED = 10;
const LAST = 16;

/** How much of each light a thing takes: the lantern is small, yet it is what one looks at here. */
const LIGHT: Record<string, { lantern?: RGB; warm?: RGB; cold?: RGB }> = {
  deputy: { lantern: [7.6, 6.0, 3.9], warm: [2.2, 2.0, 1.9], cold: [2.0, 2.1, 2.2] }, boom: { lantern: [16, 13, 8.4], warm: [1, 1, 1] }, handlamp: { lantern: [1.9, 1.8, 1.6] },
  ground: { lantern: [22.5, 17.6, 11], warm: [1, 1, 1] }, bank: { lantern: [13.5, 10.8, 7.2] }, wagon: { lantern: [34, 27, 17.5], warm: [2.2, 2.1, 2.0], cold: [2.2, 2.2, 2.2] },
  sign: { lantern: [6, 5.5, 4], warm: [0.72, 0.72, 0.72] }, plate: { lantern: [7, 6.5, 5], warm: [2.5, 2.3, 1.9] }, signlamps: { warm: [0.72, 0.72, 0.72] },
  lever: { lantern: [8, 7.5, 5], warm: [1.6, 1.5, 1.5], cold: [1.6, 1.6, 1.6] }, extras: { lantern: [8, 7.5, 5], warm: [1.6, 1.5, 1.5], cold: [1.4, 1.4, 1.4] },
};
/** And how much of our windows reaches it where no pane throws it. */
const SPILL: Record<string, number> = { wagon: 0.30, boom: 0.24, sign: 0.10, lever: 0.24, extras: 0.20, ground: 0.05, bank: 0.05 };

/** The darkest hour: the moon is behind the wood. */
export const DEEP: Air = { ...NIGHT, moon: [-0.85, 0.40], moonPower: 0.35, cold: 0.62, low: [0.020, 0.034, 0.040], high: [0.0055, 0.0115, 0.0155], fog: [0.0125, 0.0225, 0.0265], moonFog: [0.010, 0.016, 0.018], snow: 0.45, mist: 0.7 };

export function siding(stage: Stage, kit: Kit, trees: Kit, state: SidingState, words: { board: Texture; plate: Texture }, stop: number): Spec {
  const plateMove = new Matrix4();
  // A phone sees less of the line: there he stands closer to the board, and the lantern hangs further along the barrier.
  const aside = stop > 0.01 ? 0.36 : 0;
  const hung: readonly [number, number, number] = [HANDLE.x + aside, 1.06, -7.37];
  const lantern: Lamp & Glow = { at: [...hung], power: 0, colour: [1, 0.60, 0.11], cone: [0, 0, 0, -1], halo: 0.42, core: 0.085, size: [2.0, 2.0], shift: [0, 0] };
  /** Which of his pictures is due. */
  const picture = (): number => state.hands * LAST;
  const yellow = (gain: RGB = [7, 6.5, 5]) => { const now: RGB = [0, 0, 0]; return (): RGB => { for (const i of [0, 1, 2] as const) now[i] = gain[i] * state.lit; return now; }; };
  return {
    name: 'siding', left: 24, right: 24, air: DEEP, lamps: [lantern, ...LAMPS], country: 'wood',
    ready: () => kit.has(['stop', 'go']) && trees.has(['go']),
    build(): Thing[] {
      // The last bit of the way it slips out of his hand onto the hook.
      const carried = new Lantern(HANDLE, kit.things.rings?.map((ring, i) => (i === HOOKED ? [HANDLE.x, HANDLE.y, -HANDLE.z] : ring)));
      const things: Thing[] = grow(stage, trees, kit.things.beside ?? []);
      const lamps: [behind: Piece, before: Piece][] = [];
      for (const part of kit.parts.values()) {
        const strip = part.kind === 'strip';
        const name = strip ? part.name.slice(2) : part.name;
        const key = KEYS[name];
        if (key === undefined) continue;
        const o: PieceOptions = { key: key + (strip ? 0.02 : 0.01), role: strip ? 'strip' : 'shot', light: { ...LIGHT[name], lantern: yellow(LIGHT[name]?.lantern) } };
        if (SPILL[name]) o.spill = SPILL[name]!;
        // The trees stand far enough back for one picture from everywhere.
        if (name.startsWith('tree')) { o.role = 'both'; o.sway = 0.00016; o.phase = key * 2.4; }
        if (name === 'ground' || name === 'bank') o.glint = true;
        if (name === 'sign') o.words = { map: words.board, face: FACE };
        if (name === 'plate') { o.words = { map: words.plate, face: PLATE }; o.move = plateMove; }
        if (strip && name === 'ground') o.edges = [0.07, 28];
        const put = (own: PieceOptions): Piece => { const piece = new Piece(kit, part, stage.uniforms, own); piece.stop = stop; things.push(piece); return piece; };
        if (name !== 'handlamp') { put(o); continue; }
        // Behind the barrier until he lifts it over; at that moment it is clear of it.
        o.x = aside;
        o.move = carried.move;
        lamps.push([put({ ...o, key: BEHIND + (strip ? 0.02 : 0.01) }), put(o)]);
      }
      things.push(...deputy(stage, kit, { key: HIM, stop, x: aside, foot: SNOW, legs: -0.14 * aside, doing: state, down: 3, heads: HEADS, light: { ...LIGHT.deputy, lantern: yellow(LIGHT.deputy!.lantern) }, spill: 0.34, over: [HAND, OVER] }));
      LAMPS.forEach((lamp) => things.push(halo(stage, 8.65, lamp, lamp)));
      // Its light goes first: on which side of the barrier it hangs, the lantern itself has to know in the same picture.
      things.unshift(halo(stage, 7.3, { ...lantern, at: [...hung] }, lantern, (f, at) => {
        const p = picture();
        plateMove.makeTranslation(0, 0.56 * (1 - state.plate), 0);
        carried.step(f, p < HOOKED ? p : null, SNOW, (time) => 0.016 * Math.sin(time * 1.6) + 0.008 * Math.sin(time * 1.03 + 2), HOOKED - p);
        for (const [behind, before] of lamps) { behind.shown = p < ABOVE ? 1 : 0; before.shown = 1 - behind.shown; }
        lantern.at.forEach((_, i) => { lantern.at[i] = hung[i]! + carried.way.getComponent(i); });
        at.add(carried.way);
        lantern.power = 0.62 * state.lit;
        return state.lit;
      }));
      things.push(
        powder(stage, 8.6, [-0.70, 3.45, 2.80, -8.52], 260, 0.0080, 77, () => state.shaken[0]!),
        breath(stage, 7.6, [-1.36 + aside, 2.03, -7.68]),
      );
      return things;
    },
  };
}
