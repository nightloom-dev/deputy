/** 02:14. Redis asks to come along; a card already says no. */
import { Matrix4, Vector3, type Texture } from 'three';
import { type Air, NIGHT, type RGB } from '../air.ts';
import { type Doing, type Heads, Lantern, deputy } from '../figure.ts';
import type { Kit } from '../load.ts';
import { breath, halo, hands, lens, powder, smoke } from '../live.ts';
import { type Frame, Piece, type PieceOptions, type Thing } from '../piece.ts';
import { type Stage, turn } from '../stage.ts';
import { grow } from './wood.ts';
import type { Lamp, Spec } from '../world.ts';
import type { Glow } from '../live.ts';

/** What has happened here so far. */
export interface HaltState extends Doing {
  /** The plate under the board: 0 behind it, 1 hanging. */
  plate: number;
  /** Signal arm: 0 stop, 1 clear. */
  arm: number;
  /** How much of this waits for the owner: the lantern in his hand burns yellow then. */
  waits: number;
  /** Seconds since the plate hit its stop and since the arm did. */
  shaken: [number, number];
}

const LAMPS: (Lamp & Glow)[] = [
  { at: [-0.135, 3.47, -9.08], power: 1.5, colour: [1, 0.76, 0.5], cone: [0, -1, 0.12, 0.30], halo: 0.06, core: 0.06, size: [1.7, 1.5], shift: [0, -0.7] },
  { at: [1.705, 3.47, -9.08], power: 1.5, colour: [1, 0.76, 0.5], cone: [0, -1, 0.12, 0.30], halo: 0.06, core: 0.06, size: [1.7, 1.5], shift: [0, -0.7] },
  { at: [4.55, 3.50, -10.25], power: 1.9, colour: [1, 0.72, 0.43], cone: [0, 0, 0, -1], halo: 0.72, core: 0.05, size: [2.6, 2.6], shift: [0, -0.3] },
  { at: [-4.44, 1.84, -12.75], power: 0.8, colour: [1, 0.6, 0.28], cone: [0, 0, 1, 0.1], halo: 0.5, core: 0.34, size: [2.0, 1.6], shift: [0, -0.1] },
  { at: [-1.80, 2.23, -11.98], power: 0.16, colour: [1, 0.58, 0.24], cone: [0, 0, 0, -1], halo: 0.10, core: 0.03, size: [0.8, 0.8], shift: [0, 0] },
  { at: [2.775, 1.40, -9.06], power: 0.16, colour: [1, 0.6, 0.26], cone: [0, 0, 0, -1], halo: 0.075, core: 0.03, size: [0.8, 0.8], shift: [0, 0] },
];

/** Far to near: how far away each layer counts as being. */
const KEYS: Record<string, number> = {
  ground: 100, tree7: 24, tree6: 23.5, tree11: 23, tree15: 22.5, tree5: 22, tree8: 21, tree4: 19.5, tree3: 19, tree12: 18.5, sem: 17.3, arm: 17.2,
  tree17: 16.8, tree9: 16.6, tree18: 16.2, tree16: 15.8, tree2: 15, tree14: 14.8, fence: 14, tree10: 13, platform: 12.6, hutback: 12.5, hutfront: 12.3, tree1: 11.8, tree13: 11, lamp: 10.4, freight: 10.1,
  plate: 9.9, sign: 9.8, signlamps: 9.7, handlamp: 8.9, bank: 7.5, pole: 3.25,
};

const PIVOT = new Vector3(4.95, 6.05, -17.07);
const HANDLE = new Vector3(2.775, 1.61, -9.06);
/** The snow under his boots, and the pictures of his head: he reads the card, then looks up. */
const SNOW = 0.60;
const HEADS: Heads = [[-3.6, 6], [-1.7, 5], [0, 2], [1.4, 3], [2.8, 4]];
const FACE: [number, number, number, number] = [0.785 - 1.58, 2.45 - 0.8175, 3.16, 1.635];
const PLATE: [number, number, number, number] = [0.785 - 0.55, 2.45 - 0.8425 - 0.13 - 0.4, 1.1, 0.4];

/** No two halts of a line are quite the same: what is not there, what the air is like, and what time it is. */
export interface Looks { without?: readonly string[]; air?: Air; time?: string }

export function halt(stage: Stage, kit: Kit, trees: Kit, state: HaltState, words: { board: Texture; plate: Texture }, stop: number, looks: Looks = {}): Spec {
  const plateMove = new Matrix4();
  const armMove = new Matrix4();
  const hand: Lamp & Glow = { ...LAMPS[5]! };
  const lamps = [...LAMPS.slice(0, 5), hand];
  const lantern = (gain: RGB): ((f: Frame) => RGB) => {
    const now: RGB = [1, 1, 1];
    return (f) => { for (const i of [0, 1, 2] as const) now[i] = f.light.lantern[i] * (1 + (gain[i] - 1) * state.waits); return now; };
  };
  const signal = (): RGB => {
    const go = Math.min(1, Math.max(0, state.arm * 1.6 - 0.5));
    return [1 - go + 0.03 * go, 0.06 * (1 - go) + 0.75 * go, 0.03 * (1 - go) + 0.42 * go];
  };
  return {
    name: 'halt', left: 24, right: 24, air: looks.air ?? NIGHT, lamps, country: 'wood',
    ready: () => kit.has(['stop', 'go']) && trees.has(['go']),
    build(): Thing[] {
      const carried = new Lantern(HANDLE);
      const things: Thing[] = grow(stage, trees, kit.things.beside ?? []);
      for (const part of kit.parts.values()) {
        const strip = part.kind === 'strip';
        const name = strip ? part.name.slice(2) : part.name;
        const key = KEYS[name];
        if (key === undefined || looks.without?.includes(name)) continue;
        const o: PieceOptions = { key: key + (strip ? 0.02 : 0.01), role: strip ? 'strip' : 'shot' };
        if (name.startsWith('tree')) { o.sway = 0.00016; o.phase = key * 2.4; }
        if (name === 'platform' || name === 'bank') o.glint = true;
        if (name === 'sign') o.words = { map: words.board, face: FACE };
        if (name === 'plate') { o.words = { map: words.plate, face: PLATE }; o.move = plateMove; }
        if (name === 'arm') o.move = armMove;
        if (name === 'handlamp') { o.move = carried.move; o.light = { lantern: lantern([1.7, 1.5, 0.7]) }; }
        if (name === 'sem') o.light = { signal: () => signal().map((v) => v * 0.9) as RGB };
        if (strip && name === 'ground') o.edges = [0.07, 28];
        const piece = new Piece(kit, part, stage.uniforms, o);
        piece.stop = stop;
        things.push(piece);
      }
      things.push(...deputy(stage, kit, { key: 9, stop, foot: SNOW, doing: state, down: 2, heads: HEADS, light: { lantern: lantern([3.4, 2.7, 1.1]) } }));
      lamps.forEach((lamp, i) => {
        const key = [9.6, 9.5, 10.3, 12.2, 12.1, 8.8][i]!;
        things.push(halo(stage, key, lamp, lamp, i !== 5 ? undefined : (f, at, colour) => {
          plateMove.makeTranslation(0, 0.56 * (1 - state.plate), 0);
          turn(armMove, PIVOT, 0.82 * state.arm);
          carried.step(f, 0, SNOW, (time) => 0.022 * Math.sin(time * 1.9) + 0.011 * Math.sin(time * 1.13 + 2));
          at.add(carried.way);
          const w = state.waits;
          hand.power = 0.16 + 0.44 * w;
          hand.colour = [1, 0.6, 0.26 - 0.15 * w];
          colour.set(...hand.colour);
          return 1 + 4.5 * w;
        }));
      });
      things.push(
        lens(stage, 17.0, [5.185, 5.91, -16.95], signal),
        hands(stage, 12.4, [-3.18, 2.18, -12.73], 0.185, looks.time ?? '02:14'),
        smoke(stage, 14.2, [-2.75, 4.86, -14.12], [4.8, 3.0], [0.045, 0.026, 0.010], [0.078, 0.104, 0.112]),
        powder(stage, 9.4, [-0.78, 3.30, 3.12, -9.52], 340, 0.0085, 71, () => state.shaken[0]),
        powder(stage, 17.1, [3.75, 6.12, 1.1, -17.0], 70, 0.013, 83, () => state.shaken[1]),
        breath(stage, 8.7, [3.0, 2.15, -8.62]),
      );
      return things;
    },
  };
}
