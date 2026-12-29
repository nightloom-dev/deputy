import { readdir, readFile } from "node:fs/promises";
import pg from "pg";

const LOCAL = "postgresql:///demo?host=/var/run/postgresql";
const MIGRATIONS = new URL("./migrations/", import.meta.url);

// schema is for the tests: each one works in its own.
export function openPool(schema?: string): pg.Pool {
  return new pg.Pool({
    connectionString: process.env.DATABASE_URL || LOCAL,
    ...(schema && { options: `-c search_path=${schema}` }),
  });
}

/** Applies, in order, the files of migrations/ that schema_migrations does not list yet. Returns their names. */
export async function migrate(pool: pg.Pool): Promise<string[]> {
  const client = await pool.connect();
  try {
    await client.query("create table if not exists schema_migrations (name text primary key)");
    const done = new Set((await client.query("select name from schema_migrations")).rows.map((row) => row.name));
    const pending = (await readdir(MIGRATIONS)).filter((name) => name.endsWith(".sql") && !done.has(name)).sort();
    for (const name of pending) {
      await client.query("begin");
      await client.query(await readFile(new URL(name, MIGRATIONS), "utf8"));
      await client.query("insert into schema_migrations (name) values ($1)", [name]);
      await client.query("commit");
    }
    return pending;
  } finally {
    // A connection that failed inside a transaction does not go back to the pool.
    client.release(true);
  }
}
