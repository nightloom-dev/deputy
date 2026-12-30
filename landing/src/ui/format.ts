import { minutesFrom } from './clock.ts';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const parts = (iso: string): [number, number, number] => iso.split('-').map(Number) as [number, number, number];

/** '2026-11-14' → '14 November' */
export function day(iso: string): string {
  const [, m, d] = parts(iso);
  return `${d} ${MONTHS[m - 1]}`;
}

/** '2026-11-14' → '14 Nov' */
export function shortDay(iso: string): string {
  const [, m, d] = parts(iso);
  return `${d} ${MONTHS[m - 1]!.slice(0, 3)}`;
}

/** '2026-12-28' → 'Monday' */
export function weekday(iso: string): string {
  const [y, m, d] = parts(iso);
  return DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]!;
}

export const today = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

/** 9.6 → '$9.60', 15 → '$15' */
export const money = (n: number): string => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

/** '23:40', '07:12' → '7 h 32 min' */
export function duration(from: string, to: string): string {
  const total = (minutesFrom(to) - minutesFrom(from) + 1440) % 1440;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return [h && `${h} h`, m && `${m} min`].filter(Boolean).join(' ');
}

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
export const word = (n: number): string => WORDS[n] ?? String(n);
export const upper = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
export const plural = (n: number, one: string, many = `${one}s`): string => (n === 1 ? one : many);
