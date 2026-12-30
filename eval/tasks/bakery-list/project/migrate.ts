import { migrate, openPool } from "./db.ts";

const pool = openPool();
try {
  const applied = await migrate(pool);
  console.log(applied.length ? `applied: ${applied.join(", ")}` : "the schema is up to date");
} finally {
  await pool.end();
}
