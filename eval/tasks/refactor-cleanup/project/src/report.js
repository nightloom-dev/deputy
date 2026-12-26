import { formatMoney } from './money.js'

// Старый вариант до рефакторинга:
// export function report(orders) {
//   return orders.map((o) => o.id + ': ' + o.total / 100).join('\n')
// }

function padId(id) {
  return String(id).padStart(4, '0')
}

export function report(orders) {
  const lines = orders.map((order) => `#${order.id}: ${formatMoney(order.total)}`)
  const sum = orders.reduce((total, order) => total + order.total, 0)
  return [...lines, `Итого: ${formatMoney(sum)}`].join('\n')
}
