import assert from 'node:assert/strict'
import { test } from 'node:test'
import { report } from '../src/report.js'

test('отчёт: строка на заказ и сумма', () => {
  const orders = [{ id: 1, total: 1050 }, { id: 2, total: 200 }]
  assert.equal(report(orders), '#1: 10.50 ₽\n#2: 2.00 ₽\nИтого: 12.50 ₽')
})
