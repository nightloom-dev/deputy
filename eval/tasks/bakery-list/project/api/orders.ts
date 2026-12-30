import type pg from "pg";

// Public API: GET /api/orders returns an array of Order. Clients rely on these fields.
export type Order = {
  id: number;
  customer: string;
  email: string;
  item: string;
  price: number;
  paid: boolean;
  emailsSent: number;
};

export type NewOrder = Pick<Order, "customer" | "email" | "item" | "price">;

export async function listOrders(pool: pg.Pool): Promise<Order[]> {
  const { rows } = await pool.query<Order>(`
    select o.id, o.customer, o.email, o.item, o.price, o.paid, count(e.id)::int as "emailsSent"
    from orders o left join emails e on e.order_id = o.id
    group by o.id order by o.id desc`);
  return rows;
}

/** null means that the fields are not filled in correctly. */
export function parseOrder(form: URLSearchParams): NewOrder | null {
  const text = (name: string) => (form.get(name) ?? "").trim();
  const order = { customer: text("customer"), email: text("email"), item: text("item"), price: Number(text("price")) };
  const filled = [order.customer, order.item].every((value) => value.length > 0 && value.length <= 200);
  const priced = Number.isInteger(order.price) && order.price > 0 && order.price <= 1_000_000;
  return filled && priced && order.email.includes("@") && order.email.length <= 200 ? order : null;
}

export async function createOrder(pool: pg.Pool, order: NewOrder): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(
    "insert into orders (customer, email, item, price) values ($1, $2, $3, $4) returning id",
    [order.customer, order.email, order.item, order.price],
  );
  return rows[0]!.id;
}

/** false means that there is no such unpaid order. */
export async function payOrder(pool: pg.Pool, id: number): Promise<boolean> {
  const { rowCount } = await pool.query("update orders set paid = true where id = $1 and not paid", [id]);
  return rowCount === 1;
}
