import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openOrders } from '../src/orders.js';

const waitingIds = (orders) => orders.waiting().map((order) => order.id);

test('unshipped orders wait for shipping', () => {
  assert.deepEqual(waitingIds(openOrders()), [2]);
});

test('a new order waits, a shipped one does not', () => {
  const orders = openOrders();
  const { id } = orders.create('spoon');
  assert.deepEqual(waitingIds(orders), [2, id]);
  orders.ship(id);
  assert.deepEqual(waitingIds(orders), [2]);
});
