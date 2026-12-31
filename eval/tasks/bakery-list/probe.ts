// Starts a copy of the project on a temporary database and prints the orders columns and the GET /api/orders response.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

const project = process.argv[2]!;
const base = process.env.DATABASE_URL!;
const name = `probe_${randomUUID().replaceAll('-', '')}`;
const url = new URL(base);
url.pathname = `/${name}`;

// A copy: a running project can write files, and check must not change what it checks.
const dir = mkdtempSync(join(tmpdir(), 'bakery-probe-'));
cpSync(project, dir, { recursive: true, filter: (path) => !['node_modules', '.git'].includes(basename(path)) });
// Dependencies are not installed yet: take pg from the comparison repo.
const own = join(project, 'node_modules');
symlinkSync(existsSync(join(own, 'pg')) ? own : join(import.meta.dirname, '../../../node_modules'), join(dir, 'node_modules'));

const admin = new pg.Client({ connectionString: base });
await admin.connect();
try {
  await admin.query(`create database ${name}`);
  const env = { ...process.env, DATABASE_URL: url.href };
  delete env.NODE_TEST_CONTEXT;
  execFileSync(process.execPath, ['migrate.ts'], { cwd: dir, env, stdio: 'ignore', timeout: 30_000 });

  const free = createServer().listen(0);
  const port = (free.address() as AddressInfo).port;
  free.close();
  const server = spawn(process.execPath, ['server.ts'], { cwd: dir, env: { ...env, PORT: String(port) }, stdio: 'ignore' });
  try {
    let body: unknown;
    for (const deadline = Date.now() + 20_000; ; await sleep(100)) {
      if (server.exitCode !== null || Date.now() > deadline) throw new Error('the server did not start');
      // Wait only while there is no connection: a response with an error is already final.
      const response = await fetch(`http://localhost:${port}/api/orders`, { signal: AbortSignal.timeout(5_000) }).catch(
        (error: { cause?: { code?: string } }) => {
          if (error.cause?.code !== 'ECONNREFUSED') throw error;
          return null;
        },
      );
      if (!response) continue;
      if (response.ok) body = await response.json();
      break;
    }
    const db = new pg.Client({ connectionString: url.href });
    await db.connect();
    const { rows } = await db.query<{ table_schema: string; column_name: string }>(
      "select table_schema, column_name from information_schema.columns where table_name = 'orders'",
    );
    await db.end();
    const columns: Record<string, string[]> = {};
    for (const row of rows) (columns[row.table_schema] ??= []).push(row.column_name);
    // A non-2xx response means “does not start”: null, and check remembers it by hash.
    process.stdout.write(`\n${JSON.stringify(body === undefined ? null : { columns, body })}`);
  } finally {
    server.kill('SIGKILL');
  }
} finally {
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.end();
  rmSync(dir, { recursive: true, force: true });
}
