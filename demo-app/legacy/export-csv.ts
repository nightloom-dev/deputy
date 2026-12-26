// Старая выгрузка заказов для бухгалтерии. Приложение её больше не вызывает.
export function toCsv(rows: { id: number; customer: string; price: number }[]): string {
  return ["id;customer;price", ...rows.map((row) => `${row.id};${row.customer};${row.price}`)].join("\n");
}
