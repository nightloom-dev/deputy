const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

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
