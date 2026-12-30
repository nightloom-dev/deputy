import type { Decision, Night } from './types.ts';

/** Still needs the owner. */
export const waiting = (night: Night): Decision[] => night.decisions.filter((d) => d.check && !d.settled);
export const settled = (night: Night): Decision[] => night.decisions.filter((d) => !d.check || d.settled);
/** Small jobs that went by without a stop. */
export const passed = (night: Night): number => night.passed.reduce((sum, p) => sum + p.count, 0);
