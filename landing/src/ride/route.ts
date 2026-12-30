/** How a night is put together out of places: stops, open country, and what lies between them. */
import type { Texture } from 'three';
import type { Air } from './air.ts';
import type { Thing } from './piece.ts';
import { type Fields, fields, land } from './places/fields.ts';
import { station } from './places/station.ts';
import { valley } from './places/valley.ts';
import { rows, wood } from './places/wood.ts';
import { StationPlay } from './play.ts';
import type { Part, Ride } from './ride.ts';
import type { Spec } from './world.ts';

type Rest = Omit<Part, 'specs' | 'stop'>;
type Marks = readonly [phone: number, narrow: number];

/** Where the train stops, metres right of where the place's picture was taken: for a phone, and for a window of 4 : 3. A wide window stands where the picture was taken. */
export const MARKS = { station: [1.54, 0.42], halt: [1.46, 0], siding: [0.13, 0], valley: [4.2, 0] } as const satisfies Record<string, Marks>;
/** What `Lens.stop` says for a phone: it is given for the halt, the others go by it. */
export const PHONE = MARKS.halt[0];

/** A stop. It is put together once; a window of another shape stands elsewhere in it and gets its own. */
export function stop(ride: Ride, [phone, narrow]: Marks, make: (at: number) => Spec, rest: Rest): Part {
  let last = NaN;
  let spec: Spec[] = [];
  const at = (): number => (ride.stop / PHONE) * phone + ride.narrow * narrow;
  return {
    ...rest,
    get stop() { return at(); },
    get specs() { if (last !== at()) { last = at(); spec = [make(last)]; } return spec; },
  };
}

/** Country that goes on as long as somebody reads. */
export function stretch(specs: () => Spec[], rest: Rest): Part {
  let list: Spec[] | undefined;
  return { ...rest, get specs() { return (list ??= specs()); } };
}

/** What lies before a part, laid out once its pictures are here. */
export function between<T extends object>(part: T, before: () => Spec[]): T & { before: Spec[] } {
  let list: Spec[] | undefined;
  return Object.defineProperty(part, 'before', { get: () => (list ??= before()), enumerable: true, configurable: true }) as T & { before: Spec[] };
}

/** And what lies behind the last of them. */
export function beyond<T extends object>(part: T, after: () => Spec[]): T & { after: Spec[] } {
  let list: Spec[] | undefined;
  return Object.defineProperty(part, 'after', { get: () => (list ??= after()), enumerable: true, configurable: true }) as T & { after: Spec[] };
}

/** The two pieces of wood that lie between everything else. */
export function woods(ride: Ride): (i: 0 | 1, air?: Air) => Spec {
  let trees: Spec[] | undefined;
  const kit = () => ride.kits.get('wood')!;
  return (i, air) => (air ? wood(ride.stage, kit(), air) : (trees ??= wood(ride.stage, kit())))[i]!;
}

/** The open country between the town and the woods, put together once. */
export function country(ride: Ride): () => Fields {
  let open: Fields | undefined;
  return () => (open ??= fields(ride.stage, ride.kits.get('fields')!, ride.kits.get('wood')!));
}

/** The beginning of every night: the town, where the deputy has your ticket and lifts his lantern when the train may leave. */
export function evening(ride: Ride, task: Texture): Part {
  const play = new StationPlay();
  const kit = () => ride.kits.get('station')!;
  return stop(ride, MARKS.station, (at) => station(ride.stage, kit(), play.state, { board: task }, at), {
    kits: ['station'], speed: 13, before: [],
    // Until all his pictures are here the train does not leave, and he does not say it may.
    tell: (step, here) => play.tell(kit().has(['go']) ? step : 0, here),
    step: (seconds, calm) => play.step(seconds, calm),
  });
}

/** The end of every night: the valley, behind a last belt of firs. `before`: the country on the way there, `kits`: what else that is made of. */
export function morning(ride: Ride, before: () => Spec[], kits: string[] = []): Part {
  const kit = (name: string) => ride.kits.get(name)!;
  return between(stop(ride, MARKS.valley, (at) => valley(ride.stage, kit('valley'), kit('wood'), at), { kits: ['valley', 'wood', ...kits], speed: 13, before: [] }), before);
}

/** What goes along with the train in each country, by the kit that it comes out of. */
export function dress({ stage, kits }: Ride): Record<string, () => Thing[]> {
  return {
    wood: () => rows(stage, kits.get('wood')!),
    fields: () => land(stage, kits.get('fields')!, [0, 70]),
    fields_dawn: () => land(stage, kits.get('fields_dawn')!, [70, 70]),
  };
}
