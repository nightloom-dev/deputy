import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type pg from "pg";
import { createOrder, listOrders, parseOrder, payOrder } from "./api/orders.ts";
import { sendEmail } from "./mailer.ts";
import { renderPage } from "./page.ts";

const BODY_LIMIT = 10_000;

async function readForm(req: IncomingMessage): Promise<URLSearchParams | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > BODY_LIMIT) return null;
    chunks.push(chunk as Buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

function reply(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, { "content-type": `${type}; charset=utf-8` }).end(body);
}

export function createApp(pool: pg.Pool, mailDelayMs: number): Server {
  const back = (res: ServerResponse) => res.writeHead(303, { location: "/" }).end();

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const route = `${req.method} ${(req.url ?? "/").split("?")[0]}`;
    if (route === "GET /") return reply(res, 200, "text/html", renderPage(await listOrders(pool)));
    if (route === "GET /api/orders") return reply(res, 200, "application/json", JSON.stringify(await listOrders(pool)));

    if (route === "POST /orders") {
      const form = await readForm(req);
      const order = form && parseOrder(form);
      if (!order) return reply(res, 400, "text/plain", "Fill in every field of the order");
      const id = await createOrder(pool, order);
      // The email goes out inside the request: the page waits for the mail server.
      await sendEmail(pool, id, `Order #${id} received`, mailDelayMs);
      return void back(res);
    }

    const pay = /^POST \/orders\/(\d{1,9})\/pay$/.exec(route);
    if (pay) {
      const id = Number(pay[1]);
      if (!(await payOrder(pool, id))) return reply(res, 404, "text/plain", "No such unpaid order");
      await sendEmail(pool, id, `Payment for order #${id} received`, mailDelayMs);
      return void back(res);
    }

    reply(res, 404, "text/plain", "Not found");
  }

  return createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      console.error(error);
      if (!res.headersSent) reply(res, 500, "text/plain", "Server error");
      else res.destroy();
    });
  });
}
