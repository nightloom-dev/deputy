// The old order export for the accountant. The app no longer calls it.
export function toCsv(rows: { id: number; customer: string; price: number }[]): string {
  return ["id;customer;price", ...rows.map((row) => `${row.id};${row.customer};${row.price}`)].join("\n");
}
