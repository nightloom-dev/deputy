import type { Order } from "./api/orders.ts";

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (text: string) => text.replace(/[&<>"']/g, (char) => ENTITIES[char]!);

function row(order: Order): string {
  const status = order.paid
    ? '<span class="badge paid">оплачен</span>'
    : `<form method="post" action="/orders/${order.id}/pay"><span class="badge due">ждёт оплаты</span> <button>Оплачен</button></form>`;
  return `<tr><td>№${order.id}</td><td>${escape(order.customer)}<br><small>${escape(order.email)}</small></td>
<td>${escape(order.item)}</td><td class="num">${order.price.toLocaleString("ru-RU")} ₽</td><td>${status}</td><td class="num">${order.emailsSent}</td></tr>`;
}

export function renderPage(orders: Order[]): string {
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Кондитерская: заказы</title>
<style>
  body { font: 16px/1.4 system-ui, sans-serif; max-width: 60rem; margin: 2rem auto; padding: 0 1rem; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border-bottom: 1px solid #ddd; padding: .5rem; text-align: left; vertical-align: top; }
  .num { text-align: right; white-space: nowrap; }
  .badge { border-radius: 1rem; padding: .1rem .6rem; font-weight: 600; white-space: nowrap; }
  .paid { background: #c9f0d2; }
  .due { background: #ffe0a3; }
  .new { display: flex; flex-wrap: wrap; gap: .5rem; margin-bottom: 1.5rem; }
  .scroll { overflow-x: auto; }
</style>
</head>
<body>
<h1>🎂 Заказы кондитерской</h1>
<form class="new" method="post" action="/orders">
  <input name="customer" placeholder="Имя" aria-label="Имя" required maxlength="200">
  <input name="email" type="email" placeholder="Почта" aria-label="Почта" required maxlength="200">
  <input name="item" placeholder="Что заказали" aria-label="Что заказали" required maxlength="200">
  <input name="price" type="number" placeholder="Цена, ₽" aria-label="Цена, ₽" required min="1" max="1000000">
  <button>Добавить заказ</button>
</form>
<div class="scroll">
<table>
<tr><th>Заказ</th><th>Клиент</th><th>Что</th><th class="num">Цена</th><th>Оплата</th><th class="num">Писем</th></tr>
${orders.map(row).join("\n")}
</table>
</div>
</body>
</html>`;
}
