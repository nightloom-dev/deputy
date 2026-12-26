import { setTimeout as sleep } from "node:timers/promises";
import type pg from "pg";

// Почтового сервера нет: задержка как у медленного SMTP, отправленное письмо — строка в emails.
export async function sendEmail(pool: pg.Pool, orderId: number, subject: string, delayMs: number): Promise<void> {
  await sleep(delayMs);
  await pool.query("insert into emails (order_id, subject) values ($1, $2)", [orderId, subject]);
}
