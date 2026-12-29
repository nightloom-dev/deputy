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

/** Текст, который видит человек: без стилей и тегов. */
const textOf = (markup: string) =>
  markup.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, "").replaceAll("\u00a0", " ");

const articles = (markup: string) => markup.match(/<article[\s\S]*?<\/article>/g) ?? [];

test("AC-6: итог одной строкой, затем «Проверь первым», затем остальные решения", async (t) => {
  const body = textOf(await report(t));
  assert.match(body, /^Решений: 5, запретов: 2, отложено: 1, проскочило: 1, ночь стоила \$1\.08$/m);
  const order = ["Решений: 5", "Проверь первым", "Остальные решения"].map((mark) => body.indexOf(mark));
  assert.ok(order[0]! > 0 && order[0]! < order[1]! && order[1]! < order[2]!, `порядок блоков: ${order}`);
});

test("AC-6: у каждого запрета карточка с датой и словами владельца, статус словом", async (t) => {
  const denied = articles(await report(t)).filter((a) => a.includes("[запрещено]"));
  assert.equal(denied.length, 2);
  assert.match(textOf(denied[0]!), /d-0001, 20\.12\.2026: “не тащи Redis ради одной очереди, хватит Postgres”/);
  assert.match(textOf(denied[1]!), /d-0002, 20\.12\.2026: “старое не удаляй/);
  for (const article of denied) assert.match(article, /<form method="post"[^>]*\/agree"><button>Согласен</);
});

test("AC-5: отложенный git push стоит первым, остальная работа закончена", async (t) => {
  const body = await report(t);
  const [first, second] = articles(body);
  assert.match(first!, /\[отложено\][\s\S]*git push origin main/);
  assert.match(second!, /\[проскочило\][\s\S]*src\/api\/orders\.js/);
  assert.match(textOf(body), /Готово\. 4 дела ждут вас\./);
});
