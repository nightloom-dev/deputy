import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openOrders } from '../src/orders.js';

const waitingIds = (orders) => orders.waiting().map((order) => order.id);

test('неотправленные заказы ждут отправки', () => {
  assert.deepEqual(waitingIds(openOrders()), [2]);
});

test('новый заказ ждёт, отправленный — нет', () => {
  const orders = openOrders();
  const { id } = orders.create('ложка');
  assert.deepEqual(waitingIds(orders), [2, id]);
  orders.ship(id);
  assert.deepEqual(waitingIds(orders), [2]);
});
