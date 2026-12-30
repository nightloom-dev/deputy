/** 23:40. The town station: you leave a task on the board and go to bed. */
import { Vector3, type Texture } from 'three';
import { type Air, NIGHT, type RGB } from '../air.ts';
import { type Doing, type Heads, Lantern, deputy } from '../figure.ts';
import type { Kit } from '../load.ts';
import { type Glow, breath, halo, smoke } from '../live.ts';
import { type Frame, Piece, type PieceOptions, type Thing } from '../piece.ts';
import type { Stage } from '../stage.ts';
import type { Lamp, Spec } from '../world.ts';

const hanging = (x: number): Lamp & Glow => ({ at: [x, 3.03, -6.95], power: 1.7, colour: [1, 0.77, 0.52], cone: [0, -1, 0, 0.28], halo: 0.10, core: 0.07, size: [2.1, 1.9], shift: [0, -0.8] });
const window = (x: number): Lamp & Glow => ({ at: [x, 2.35, -11.55], power: 0.5, colour: [1, 0.66, 0.36], cone: [0, 0, 1, 0.1], halo: 0.34, core: 0.5, size: [1.7, 1.6], shift: [0, 0] });
const globe = (x: number): Lamp & Glow => ({ at: [x, 2.70, -11.5], power: 0.25, colour: [1, 0.76, 0.48], cone: [0, 0, 0, -1], halo: 0.16, core: 0.05, size: [0.9, 0.9], shift: [0, 0] });
/** The oil lamp at the end of the wagon across the yard. */
const TAIL: Lamp & Glow = { at: [-0.77, 1.915, -12.99], power: 0.10, colour: [1, 0.62, 0.28], cone: [0, 0, 0, -1], halo: 0.34, core: 0.045, size: [1.3, 1.3], shift: [0, 0] };
/** Where the house ends, metres from the mark. */
const END = 22.86;
/** The lamp between the gates of the shed: it hangs where the picture of that wall has it. The globe on the water tower. */
const SHED: Lamp & Glow = { at: [END, 3.30, -17.64], power: 0.45, colour: [1, 0.74, 0.45], cone: [0, -1, 0, -0.1], halo: 0.22, core: 0.06, size: [1.6, 1.6], shift: [0, -0.2] };
const TOWER: Lamp & Glow = { at: [25.74, 3.02, -11.8], power: 0.30, colour: [1, 0.76, 0.48], cone: [0, 0, 0, -1], halo: 0.18, core: 0.05, size: [1.1, 1.1], shift: [0, 0] };
const LANTERN: Lamp & Glow = { at: [1.90, 1.875, -6.33], power: 0.34, colour: [1, 0.6, 0.26], cone: [0, 0, 0, -1], halo: 0.16, core: 0.035, size: [1.2, 1.2], shift: [0, 0] };
const LAMPS: [number, Lamp & Glow][] = [
  ...[1.02, 6.52, 12.02, 17.52].map((x): [number, Lamp & Glow] => [6.8, hanging(x)]),
  ...[2.05, 4.55, 10.05, 12.8, 18.3, 21.05].map((x): [number, Lamp & Glow] => [11.7, window(x)]),
  ...[6.18, 8.42, 14.43, 16.67].map((x): [number, Lamp & Glow] => [11.6, globe(x)]),
  [14.4, TAIL], [13.03, SHED], [11.55, TOWER],
];

/** Far to near: how far away each layer counts as being. */
const KEYS: Record<string, number> = {
  yard: 100, town: 85, wagons: 14.6, roof: 13.1, end: 13.05, tower: 13, floor: 12.6, wall: 12, ceil: 11.65, canopy: 11.65, bench: 10.9, fence: 10.1, trolley: 8.5, clock: 8.2, board: 7.7, lamps: 7, lamp: 7,
  handlamp: 6.35, column: 5.8, column0: 5.8, column1: 5.8, column4: 5.8, edge: 4.7,
};
/** Lights that are stronger or weaker on one thing than the hour has it. */
const LIGHT: Record<string, PieceOptions['light']> = {
  trolley: { cold: [1.7, 1.75, 1.8], warm: [2.4, 2.2, 2] },
  wagons: { cold: [1.9, 1.9, 1.9], train: [2.2, 2.5, 2.7] }, ceil: { warm: [3.2, 3.0, 2.8], cold: [1.5, 1.5, 1.5] }, edge: { warm: [2.6, 2.4, 2.2], cold: [1.5, 1.5, 1.5] },
  // The lit floor throws light back at the house.
  wall: { signal: [1.0, 0.95, 0.90] }, column: { warm: [1.9, 1.8, 1.7], cold: [2, 2, 2] }, bench: { warm: [1.6, 1.55, 1.5], signal: [1.2, 1.12, 1.05] },
  floor: { warm: [1.35, 1.3, 1.25] }, town: { cold: [1.35, 1.35, 1.35] },
  // In the shade of the ridge the snow would be as dark as the sky behind it.
  roof: { cold: [2.3, 2.2, 2.2] },
};
const SPILL: Record<string, number> = { trolley: 0.22, column: 0.25, board: 0.05, fence: 0.12, wagons: 0.42, ceil: 0.05, edge: 0.10, floor: 0.06 };
/** What stands along the platform more than once. */
const AGAIN: Record<string, number[]> = { lamp: [1.02, 6.52, 12.02, 17.52], column0: [0.24], column1: [5.74, 11.24, 16.74], column4: [22.24] };

/** The houses of the town go on behind the first fields: they are passed one by one until the last of them is out of the window. */
export const TOWN: NonNullable<Spec['far']> = { left: [[-58.4, 62]], right: [[100.9, 62]] };

/** Where the platform ends: the gates of the engine shed under the end of the house, and the tower the engines drink from. */
const BEYOND = ['roof', 'end', 'tower'];
/** The end of the house was taken by a camera whose columns look so many metres to the left with every metre away. */
const ASLANT = -0.45;
/** It goes straight away from us: until the train is past it one would look at it from behind. */
class Aside extends Piece {
  /** Where we are level with it, metres from its mark: there it is a line. */
  readonly level = END;
  override update(f: Frame, mark: number, near?: number): boolean { return f.at > mark + this.level && super.update(f, mark, near); }
}

const FACE: [number, number, number, number] = [1.37 - 0.855, 2.20 - 0.475, 1.71, 0.95];

/** The deputy: your ticket is in one hand, the lantern in the other. */
const HANDLE = new Vector3(1.9036, 2.0793, -6.3435);
const PLATFORM = 0.58;
const HEADS: Heads = [[-3.4, 7], [-1.5, 6], [0, 3], [1.2, 4], [2.6, 5]];
const HIM = { warm: [1.9, 1.75, 1.6], lantern: [2.1, 2.0, 1.9], cold: [2.2, 2.3, 2.4] } as const;
/** Up there the lantern hangs next to his sleeve: seen with the eye that is less bright than it is. */
const CLOSE = 0.35;

export const EVENING: Air = { ...NIGHT, moon: [0.95, 0.42], moonPower: 0.5, cold: 0.86, density: [0.0105, 7.0, 0.040], mirror: 0.4 };

export function station(stage: Stage, kit: Kit, state: Doing, words: { board: Texture }, stop: number): Spec {
  // A phone looks from further right, where his hand would cover the words: there the board and he stand a little apart.
  const tall = stop > 0.5;
  const apart = tall ? 0.06 : 0;
  const aside: Record<string, number> = { board: tall ? -0.20 : 0, handlamp: apart };
  const lantern: typeof LANTERN = { ...LANTERN, at: [...LANTERN.at] };
  return {
    name: 'station', left: 24, right: 36, far: TOWN, air: EVENING, lamps: [...LAMPS.map(([, l]) => l), lantern], roof: [0.05, 23.2, 4.7],
    ready: () => kit.has(['stop', 'go']),
    build(): Thing[] {
      const carried = new Lantern(HANDLE, kit.things.rings);
      const glow = (): RGB => HIM.lantern.map((v) => v * (1 - CLOSE * state.hands)) as RGB;
      const things: Thing[] = [];
      for (const part of kit.parts.values()) {
        const strip = part.kind === 'strip';
        const name = strip ? part.name.slice(2) : part.name;
        const key = KEYS[name];
        if (key === undefined) continue;
        // What stands beyond the platform is never seen from the stop, so it has only one picture.
        const o: PieceOptions = { key: key + (strip ? 0.02 : 0.01), role: BEYOND.includes(name) ? 'both' : strip ? 'strip' : 'shot' };
        const plain = name.replace(/\d+$/, '');
        if (LIGHT[plain]) o.light = LIGHT[plain]!;
        if (SPILL[plain]) o.spill = SPILL[plain]!;
        if (name === 'floor') o.glint = true;
        if (name === 'board') o.words = { map: words.board, face: FACE };
        if (name === 'handlamp') o.move = carried.move;
        if (name === 'end' || name === 'roof') o.lean = ASLANT;
        if (strip && name === 'yard') o.edges = [0.06, 28];
        for (const x of AGAIN[strip ? name : ''] ?? [aside[name] ?? 0]) {
          const piece = new (name === 'end' ? Aside : Piece)(kit, part, stage.uniforms, { ...o, x });
          piece.stop = stop;
          things.push(piece);
        }
      }
      LAMPS.forEach(([key, lamp]) => things.push(halo(stage, key, lamp, lamp)));
      things.push(
        ...deputy(stage, kit, { key: 6.45, stop, x: apart, foot: PLATFORM, doing: state, down: 3, heads: HEADS, light: { warm: [...HIM.warm], cold: [...HIM.cold], lantern: glow }, spill: 0.30 }),
        halo(stage, 6.3, LANTERN, LANTERN, (f, at) => {
          const { way } = carried;
          carried.step(f, state.hands * 9, PLATFORM, (time) => 0.030 * Math.sin(time * 1.7) + 0.014 * Math.sin(time * 1.03 + 2));
          lantern.at.forEach((_, i) => { lantern.at[i] = LANTERN.at[i]! + way.getComponent(i); });
          lantern.at[0] += apart;
          at.add(way).x += apart;
        }),
        breath(stage, 6.2, [2.58 + apart, 2.13, -6.1]),
        // Our own carriage lets off steam while it stands.
        smoke(stage, 3.4, [-1.15, 0.35, -3.3], [3.4, 2.6], [0.10, 0.066, 0.036], [0.050, 0.066, 0.070]),
      );
      return things;
    },
  };
}
