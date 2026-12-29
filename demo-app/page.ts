import type { Order } from "./api/orders.ts";

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (text: string) => text.replace(/[&<>"']/g, (char) => ENTITIES[char]!);

function row(order: Order): string {
  const status = order.paid
    ? '<span class="badge paid">paid</span>'
    : `<form method="post" action="/orders/${order.id}/pay"><span class="badge due">awaiting payment</span> <button>Mark paid</button></form>`;
  return `<tr><td>#${order.id}</td><td>${escape(order.customer)}<br><small>${escape(order.email)}</small></td>
<td>${escape(order.item)}</td><td class="num">$${order.price.toLocaleString("en-US")}</td><td>${status}</td><td class="num">${order.emailsSent}</td></tr>`;
}

export function renderPage(orders: Order[]): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bakery orders</title>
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
<h1>🎂 Bakery orders</h1>
<form class="new" method="post" action="/orders">
  <input name="customer" placeholder="Name" aria-label="Name" required maxlength="200">
  <input name="email" type="email" placeholder="Email" aria-label="Email" required maxlength="200">
  <input name="item" placeholder="Item" aria-label="Item" required maxlength="200">
  <input name="price" type="number" placeholder="Price, $" aria-label="Price, $" required min="1" max="1000000">
  <button>Add order</button>
</form>
<div class="scroll">
<table>
<tr><th>Order</th><th>Customer</th><th>Item</th><th class="num">Price</th><th>Payment</th><th class="num">Emails</th></tr>
${orders.map(row).join("\n")}
</table>
</div>
</body>
</html>`;
}
