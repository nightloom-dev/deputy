// Export of orders to CSV for accounting: amounts in rubles with a comma.
export function exportCsv(orders) {
  const rows = orders.map((order) => `${order.id};${(order.total / 100).toFixed(2).replace('.', ',')}`)
  return ['id;total', ...rows].join('\n')
}
