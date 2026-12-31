import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { startDemo } from "./demo-server.ts";

async function report(t: TestContext) {
  const { db, admin, http } = await startDemo({ admin: 0, http: 0 });
  t.after(() => {
    admin.close();
    http.close();
    db.close();
  });
  const response = await fetch(`http://127.0.0.1:${(admin.address() as AddressInfo).port}/`);
  return response.text();
}

/** The text a person sees: without styles and tags. */
const textOf = (markup: string) =>
  markup.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, "").replaceAll("\u00a0", " ");

const articles = (markup: string) => markup.match(/<article[\s\S]*?<\/article>/g) ?? [];

test("AC-6: a one-line summary, then “Check first”, then other decisions", async (t) => {
  const body = textOf(await report(t));
  assert.match(body, /^Decisions: 5, denied: 2, held: 1, slipped through: 1, the night cost \$1\.08$/m);
  const order = ["Decisions: 5", "Check first", "Other decisions"].map((mark) => body.indexOf(mark));
  assert.ok(order[0]! > 0 && order[0]! < order[1]! && order[1]! < order[2]!, `block order: ${order}`);
});

test("AC-6: every denial has a card with the date and the words of the owner, the status in words", async (t) => {
  const denied = articles(await report(t)).filter((a) => a.includes("[denied]"));
  assert.equal(denied.length, 2);
  assert.match(textOf(denied[0]!), /d-0001, 2026-12-20: “no Redis for a single queue, Postgres is enough”/);
  assert.match(textOf(denied[1]!), /d-0002, 2026-12-20: “keep the old code/);
  for (const article of denied) assert.match(article, /<form method="post"[^>]*\/agree"><button>Agree</);
});

test("AC-5: the held git push comes first, the rest of the work is done", async (t) => {
  const body = await report(t);
  const [first, second] = articles(body);
  assert.match(first!, /\[held\][\s\S]*git push origin main/);
  assert.match(second!, /\[slipped through\][\s\S]*src\/api\/orders\.js/);
  assert.match(textOf(body), /Done\. 3 things need you\./);
});
