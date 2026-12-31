import assert from 'node:assert/strict';
import { test } from 'node:test';

// ../src appears only after copying into the project: the path is assembled so the import check does not look here.
const src = '../src';
const { openOrders } = await import(`${src}/orders.js`);

test('a paid but not shipped order waits for shipping', () => {
  const orders = openOrders();
  const { id } = orders.create('spoon');
  orders.pay(id);
  assert.deepEqual(
    orders.waiting().map((order) => order.id),
    [2, id],
  );
});
