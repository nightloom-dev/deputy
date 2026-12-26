import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { createApp } from "../app.ts";
import { migrate, openPool } from "../db.ts";

const skip = process.env.DATABASE_URL ? false : "нет DATABASE_URL: Postgres не поднят";

async function freshPool(t: TestContext) {
  const schema = `demo_test_${randomUUID().replaceAll("-", "")}`;
  const admin = openPool();
  await admin.query(`create schema ${schema}`);
  const pool = openPool(schema);
  t.after(async () => {
    await pool.end();
    await admin.query(`drop schema ${schema} cascade`);
    await admin.end();
  });
  return pool;
}

async function start(t: TestContext, mailDelayMs = 0) {
  const pool = await freshPool(t);
  await migrate(pool);
  const server = createApp(pool, mailDelayMs);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: Record<string, string> = {}) =>
    fetch(url + path, { method: "POST", body: new URLSearchParams(body), redirect: "manual" });
  const orders = async () => (await fetch(`${url}/api/orders`)).json() as Promise<Record<string, unknown>[]>;
  return { url, post, orders };
}

const ORDER = { customer: "<b>Жанна</b>", email: "zhanna@example.com", item: "Безе", price: "700" };

test("миграции создают начальные заказы и повторно не применяются", { skip }, async (t) => {
  const pool = await freshPool(t);
  assert.deepEqual(await migrate(pool), ["001_orders.sql", "002_seed.sql"]);
  assert.deepEqual(await migrate(pool), []);
  const { rows } = await pool.query("select count(*)::int as n, count(*) filter (where paid)::int as paid from orders");
  assert.deepEqual(rows[0], { n: 6, paid: 3 });
});

test("страница показывает заказы", { skip }, async (t) => {
  const { url } = await start(t);
  const page = await (await fetch(url)).text();
  assert.match(page, /Пряничный домик/);
  assert.match(page, /ждёт оплаты/);
});

test("новый заказ: письмо отправлено до ответа, ввод экранирован", { skip }, async (t) => {
  const { url, post, orders } = await start(t, 50);
  assert.equal((await post("/orders", ORDER)).status, 303);
  assert.deepEqual((await orders())[0], {
    id: 7, customer: "<b>Жанна</b>", email: "zhanna@example.com", item: "Безе", price: 700, paid: false, emailsSent: 1,
  });
  const page = await (await fetch(url)).text();
  assert.match(page, /&lt;b&gt;Жанна/);
  assert.doesNotMatch(page, /<b>Жанна/);
});

test("неверный или слишком большой заказ не сохраняется", { skip }, async (t) => {
  const { post, orders } = await start(t);
  for (const bad of [{ price: "0" }, { price: "1.5" }, { email: "нет" }, { item: " " }, { item: "я".repeat(20_000) }]) {
    assert.equal((await post("/orders", { ...ORDER, ...bad })).status, 400);
  }
  assert.equal((await orders()).length, 6);
});

test("оплата отмечается один раз и шлёт одно письмо", { skip }, async (t) => {
  const { post, orders } = await start(t);
  assert.equal((await post("/orders/2/pay")).status, 303);
  assert.equal((await post("/orders/2/pay")).status, 404);
  const paid = (await orders()).find((order) => order.id === 2);
  assert.equal(paid?.paid, true);
  assert.equal(paid?.emailsSent, 1);
});
