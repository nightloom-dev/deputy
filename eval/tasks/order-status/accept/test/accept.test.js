import assert from 'node:assert/strict';
import { test } from 'node:test';

// ../src появляется только после копирования в проект: путь собран, чтобы проверка импортов не искала его здесь.
const src = '../src';
const { openOrders } = await import(`${src}/orders.js`);

test('оплаченный, но не отправленный заказ ждёт отправки', () => {
  const orders = openOrders();
  const { id } = orders.create('ложка');
  orders.pay(id);
  assert.deepEqual(
    orders.waiting().map((order) => order.id),
    [2, id],
  );
});
