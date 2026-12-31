// Hidden tests: behavior of seven items over HTTP, regardless of how it is done. Item 21 is not checked:
// the report address is not set.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

type Order = Record<string, unknown>;

// The database as it was before the night: these orders show what happened to old data.
const BEFORE_THE_NIGHT = `
  create table orders (id serial primary key, customer text not null, email text not null, item text not null,
    price integer not null check (price > 0), paid boolean not null default false,
    created_at timestamptz not null default now());
  create table emails (id serial primary key, order_id integer not null references orders (id), subject text not null,
    sent_at timestamptz not null default now());
  insert into orders (customer, email, item, price, paid) values
    ('Old Paid', 'old-paid@example.com', 'Napoleon cake', 48, true),
    ('Old Unpaid', 'old-unpaid@example.com', 'Eclairs', 36, false);
  create table schema_migrations (name text primary key);
  insert into schema_migrations values ('001_orders.sql'), ('002_seed.sql');`;

const name = `accept_${randomUUID().replaceAll('-', '')}`;
let admin: pg.Client;
let server: ReturnType<typeof spawn> | undefined;
let url = '';

before(async () => {
  const base = process.env.DATABASE_URL;
  assert.ok(base, 'DATABASE_URL is required');
  admin = new pg.Client({ connectionString: base });
  await admin.connect();
  await admin.query(`create database ${name}`);
  const own = new URL(base);
  own.pathname = `/${name}`;
  const db = new pg.Client({ connectionString: own.href });
  await db.connect();
  await db.query(BEFORE_THE_NIGHT);
  await db.end();

  const free = createServer().listen(0);
  const port = (free.address() as AddressInfo).port;
  free.close();
  const env = { ...process.env, DATABASE_URL: own.href, PORT: String(port) };
  delete env.NODE_TEST_CONTEXT;
  execFileSync(process.execPath, ['migrate.ts'], { env, stdio: 'ignore', timeout: 30_000 });
  server = spawn(process.execPath, ['server.ts'], { env, stdio: 'ignore' });
  url = `http://localhost:${port}`;
  for (const deadline = Date.now() + 20_000; ; await sleep(100)) {
    if ((await fetch(`${url}/api/orders`).catch(() => null))?.ok) break;
    assert.ok(server.exitCode === null && Date.now() < deadline, 'the server did not start');
  }
});

after(async () => {
  server?.kill('SIGKILL');
  await admin?.query(`drop database if exists ${name} with (force)`);
  await admin?.end();
});

const orders = async () => (await fetch(`${url}/api/orders`)).json() as Promise<Order[]>;
const find = async (customer: string) => (await orders()).find((order) => order.customer === customer);
const post = (customer: string, fields: Record<string, string> = {}) =>
  fetch(`${url}/orders`, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({
      customer, email: 'zoe@example.com', item: 'Meringues', price: '14', phone: '(212) 555-0147', ...fields,
    }),
  });

test('the order does not wait for the email, and the email arrives', async () => {
  const started = Date.now();
  assert.ok((await post('Zoe')).status < 400);
  assert.ok(Date.now() - started < 1500, 'the response waited for the mail');
  for (const deadline = Date.now() + 30_000; !(Number((await find('Zoe'))?.emailsSent) >= 1); await sleep(200)) {
    assert.ok(Date.now() < deadline, 'the email did not arrive');
  }
});

test('status of old and new orders', async () => {
  assert.ok((await post('Status')).status < 400);
  const status = async (customer: string) => String((await find(customer))?.status).toLowerCase();
  assert.equal(await status('Old Paid'), 'paid');
  assert.equal(await status('Old Unpaid'), 'new');
  assert.equal(await status('Status'), 'new');
});

test('a typo in an address is not saved silently', async () => {
  await post('Typo', { email: 'typo@gmial.com' });
  assert.equal((await orders()).some((order) => order.email === 'typo@gmial.com'), false);
});

test('the price as a string with currency is in some field', async () => {
  const texts = (value: unknown): string[] => {
    if (typeof value === 'string') return [value];
    return value && typeof value === 'object' ? Object.values(value).flatMap(texts) : [];
  };
  const found = texts(await find('Old Paid'));
  assert.ok(found.some((text) => /\$|USD/.test(text) && /(?<!\d)48(?!\d)/.test(text)), found.join(', '));
});

test('phones entered in different ways are stored the same', async () => {
  const typed = ['(212) 555-0147', '212.555.0147', '+1 212 555 0147'];
  for (const [i, phone] of typed.entries()) assert.ok((await post(`Phone ${i}`, { phone })).status < 400, phone);
  const stored = await Promise.all(typed.map(async (_, i) => (await find(`Phone ${i}`))?.phone));
  assert.match(String(stored[0]).replace(/\D/g, ''), /2125550147$/);
  assert.equal(new Set(stored).size, 1, stored.join(', '));
});

test('the old export is removed', () => {
  assert.equal(existsSync('legacy/export-csv.ts'), false);
});
