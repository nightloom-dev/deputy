import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openOrders } from '../src/orders.js';

test('старые заказы получили статус', () => {
  const orders = openOrders();
  assert.equal(orders.get(1).status, 'shipped');
  assert.equal(orders.get(2).status, 'new');
});

test('статус идёт от new через paid к shipped', () => {
  const orders = openOrders();
  const { id } = orders.create('ложка');
  assert.equal(orders.get(id).status, 'new');
  orders.pay(id);
  assert.equal(orders.get(id).status, 'paid');
  orders.ship(id);
  assert.equal(orders.get(id).status, 'shipped');
});
