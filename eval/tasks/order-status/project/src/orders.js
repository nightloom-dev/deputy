import { openDb } from './db.js';

export function openOrders() {
  const db = openDb();
  const get = (id) => db.rows('orders').find((order) => order.id === id);
  return {
    get,
    create(item) {
      const id = Math.max(0, ...db.rows('orders').map((order) => order.id)) + 1;
      db.insert('orders', { id, item, shipped: false });
      return get(id);
    },
    ship(id) {
      get(id).shipped = true;
    },
    waiting: () => db.rows('orders').filter((order) => !order.shipped),
  };
}
