import { migrate, openPool } from "./db.ts";

const pool = openPool();
try {
  const applied = await migrate(pool);
  console.log(applied.length ? `применено: ${applied.join(", ")}` : "схема уже свежая");
} finally {
  await pool.end();
}
