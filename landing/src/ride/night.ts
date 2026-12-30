/** The line from the evening to the morning: which places there are, in which order, and what lies between them. */
import { DAWN } from './air.ts';
import { fields } from './places/fields.ts';
import { EDGE, PATH, fog } from './places/fog.ts';
import { halt } from './places/halt.ts';
import { river } from './places/river.ts';
import { siding } from './places/siding.ts';
import { HaltPlay, SidingPlay, WalkPlay } from './play.ts';
import type { Night, Part, Ride } from './ride.ts';
import * as route from './route.ts';
import { walker } from './walker.ts';
import * as words from './words.ts';

/** The road of 00:00: three fields in turn, and the river once in four rounds. It comes early, so that whoever reads here for half a minute crosses it. */
export const road = <T>([a, b, c]: readonly T[], river: T): T[] => [a!, b!, river, c!, a!, b!, c!, a!, b!, c!, a!, b!, c!];

export function night(ride: Ride): Night {
  const { stage } = ride;
  const kit = (name: string) => ride.kits.get(name)!;
  const woods = route.woods(ride);
  const { between, stretch, MARKS, PHONE } = route;
  const stop = route.stop.bind(null, ride);
  const open = route.country(ride);

  const redis = new HaltPlay();
  const denied = { board: words.board('02:14', 'Redis', 'Claude wants it for the email queue.', 8), plate: words.plate(['Denied'], 8) };

  const push = new SidingPlay();
  const held = { board: words.board('03:50', 'git push', 'The branch is ready to go out.', 8), plate: words.plate(['Held till morning'], 8, 'waits', true) };

  /** The fifth leg: he walks beside the train, a little ahead of the middle of the window. */
  const walk = new WalkPlay();
  let line = 0;
  const offset = (): number => 1.3 - 1.15 * (ride.stop / PHONE);

  // The order is the page's: 23:40, 00:00, 02:14, 03:50, 05:40, 07:12.
  const parts: Part[] = [
    route.evening(ride, words.task('Tonight’s task', 'Add confirmation emails to orders', 8)),
    between(stretch(() => road(open().turns, river(stage, kit('river'), kit('fields'), kit('wood'), open().turns[0]!.air)), { kits: ['fields', 'wood'], later: ['river', 'express'], speed: 7.5, before: [] }), () => [open().outOfTown!]),
    between(stop(MARKS.halt, (at) => halt(stage, kit('halt'), kit('wood'), redis.state, denied, at), {
      kits: ['halt', 'wood'], speed: 13, before: [], later: ['express'], meets: 'express',
      tell: (step, here) => redis.tell(step, here),
      step: (seconds, calm) => { redis.step(seconds, calm); ride.punch = redis.punch; },
    }), () => [open().intoWood!, woods(1)]),
    between(stop(MARKS.siding, (at) => siding(stage, kit('siding'), kit('wood'), push.state, held, at), {
      kits: ['siding', 'wood'], speed: 13, before: [],
      tell: (step, here) => push.tell(step, here),
      step: (seconds, calm) => push.step(seconds, calm),
    }), () => [woods(0), woods(1)]),
    between(stretch(() => fog(stage, kit('fog'), kit('wood')), {
      kits: ['fog', 'wood'], speed: 8.5, before: [],
      pace: () => walk.pace(ride.driver.train.x, offset()),
      step: (seconds, calm) => {
        const { driver } = ride;
        // On another line he is not to be met any more.
        if (driver.line !== line) { line = driver.line; walk.x = NaN; }
        const here = driver.leg === 4 && (calm ? !driver.tunnel && driver.away(4) === 0 : driver.paced);
        walk.step(seconds, { calm, here, at: driver.train.x, speed: driver.train.v, offset: offset(), view: stage.half() * PATH });
      },
    }), () => [woods(0), woods(1, EDGE)]),
    // The first field of the night once more, in the first light. One is enough: farther would keep the reader waiting.
    route.morning(ride, () => fields(stage, kit('fields_dawn'), kit('wood'), DAWN).turns.slice(0, 1), ['fields_dawn']),
  ];
  return {
    kits: [...new Set(parts.flatMap((p) => [...p.kits, ...(p.later ?? [])]))], parts,
    dress: { ...route.dress(ride), fog: () => walker(stage, kit('fog'), walk) },
  };
}
