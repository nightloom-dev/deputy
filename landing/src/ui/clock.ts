const START = 23 * 60 + 40;

/** '02:14' → minutes since 23:40. */
export function minutesFrom(text: string): number {
  const [h = 0, m = 0] = text.split(':').map(Number);
  return (h * 60 + m - START + 1440) % 1440;
}

/** Minutes since 23:40 → '02:14'. */
export function clockText(minute: number): string {
  const t = (START + Math.round(minute)) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}
