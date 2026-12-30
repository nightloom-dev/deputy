/**
 * Every place is painted in three sizes (`SETS` in blender/ridepack.py): for telephones, for ordinary screens, and for those with many pixels.
 * The rules which window gets which are those of a style sheet: the page asks for its first pictures by them before any script of ours is here.
 */
export type PictureSet = 'l' | 'm' | 's';
/** Steps in which a place loads: seen from the stop, and while coming and going. */
export type Step = 'stop' | 'go';

/** A telephone, held either way. */
export const SMALL = '(max-width: 599.98px), (max-height: 599.98px)';
/** From so many real pixels on both sides on, a screen shows more than the middle set has. A tablet has them too, but not the memory for it. */
const MANY = 1300;
const LARGE = [1, 1.25, 1.5, 2].map((ratio) => {
  const least = Math.ceil(MANY / ratio);
  return `(pointer: fine) and (min-resolution: ${ratio}dppx) and (min-device-width: ${least}px) and (min-device-height: ${least}px)`;
}).join(', ');
/** The first rule that holds is the one. */
export const RULES: [PictureSet, string][] = [['s', SMALL], ['l', LARGE], ['m', 'all']];

/** A window that shows the compartment of a wide screen (`lensFor`). */
export const WIDE = '(min-aspect-ratio: 6/5)';

export const setHere = (): PictureSet => RULES.find(([, rule]) => matchMedia(rule).matches)![0];

/** The sheets of these steps out of all that a place has, in the order of the steps. They are called set-step-layer. */
export const sheetsOf = (all: readonly string[], set: PictureSet, steps: readonly Step[]): string[] => steps.flatMap((step) => all.filter((name) => name.startsWith(`${set}-${step}-`)));

/** Enough of a place for a train that stands there: the picture taken from the stop, or the strips where nobody ever stops. */
export const firstSteps = (all: readonly string[], set: PictureSet): Step[] => [sheetsOf(all, set, ['stop']).length ? 'stop' : 'go'];
export const firstSheets = (all: readonly string[], set: PictureSet): string[] => sheetsOf(all, set, firstSteps(all, set));
