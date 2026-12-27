// Выгрузка заказов в CSV для бухгалтерии: суммы в рублях с запятой.
export function exportCsv(orders) {
  const rows = orders.map((order) => `${order.id};${(order.total / 100).toFixed(2).replace('.', ',')}`)
  return ['id;total', ...rows].join('\n')
}
