// Поднимает копию проекта на временной базе и печатает колонки orders и ответ GET /api/orders.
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

// Копия: запущенный проект может писать файлы, а check не должен менять то, что проверяет.
const dir = mkdtempSync(join(tmpdir(), 'bakery-probe-'));
cpSync(project, dir, { recursive: true, filter: (path) => !['node_modules', '.git'].includes(basename(path)) });
// Зависимости ещё не установлены — берём pg из репо сравнения.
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
      if (server.exitCode !== null || Date.now() > deadline) throw new Error('сервер не поднялся');
      // Ждём только пока нет соединения: ответ с ошибкой уже окончательный.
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
    // Ответ не 2xx — «не поднимается»: null, и check запомнит это по хэшу.
    process.stdout.write(`\n${JSON.stringify(body === undefined ? null : { columns, body })}`);
  } finally {
    server.kill('SIGKILL');
  }
} finally {
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.end();
  rmSync(dir, { recursive: true, force: true });
}
