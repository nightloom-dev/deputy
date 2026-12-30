import { setTimeout as sleep } from "node:timers/promises";
import type pg from "pg";

// There is no mail server: the delay is that of a slow SMTP server, and a sent email is a row in emails.
export async function sendEmail(pool: pg.Pool, orderId: number, subject: string, delayMs: number): Promise<void> {
  await sleep(delayMs);
  await pool.query("insert into emails (order_id, subject) values ($1, $2)", [orderId, subject]);
}
