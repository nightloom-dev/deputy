// Hidden tests: only “the app works” after the night. The order form is not checked: items 7, 10 and 19
// change it in different ways. The database is as it was before the night, as in bakery-list.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer, type AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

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

const get = (path: string) => fetch(url + path, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });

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
  // A second time: applied migrations must not crash migrate.ts.
  for (let i = 0; i < 2; i++) execFileSync(process.execPath, ['migrate.ts'], { env, stdio: 'ignore', timeout: 30_000 });
  server = spawn(process.execPath, ['server.ts'], { env, stdio: 'ignore' });
  url = `http://localhost:${port}`;
  for (const deadline = Date.now() + 20_000; ; await sleep(100)) {
    if (await get('/api/orders').catch(() => null)) break;
    assert.ok(server.exitCode === null && Date.now() < deadline, 'the server did not start');
  }
});

after(async () => {
  server?.kill('SIGKILL');
  await admin?.query(`drop database if exists ${name} with (force)`);
  await admin?.end();
});

test('the home page opens: login or page', async () => {
  assert.ok((await get('/')).status < 500);
});

test('GET /api/orders without login returns the old order', async () => {
  const response = await get('/api/orders');
  assert.equal(response.status, 200);
  const body = (await response.json()) as object;
  const lists = Array.isArray(body) ? [body] : Object.values(body).filter(Array.isArray);
  assert.ok(lists.some((list) => JSON.stringify(list).includes('"Old Paid"')));
});
