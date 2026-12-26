import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Card, EvalResults, Night } from "../contract.ts";
import { openDb } from "./db.ts";
import { loadResults, modeTotals } from "./pages/results.ts";
import { listen } from "./server.ts";

// Только то, что важно этим тестам: id (из него и source) и тексты.
const card = (id: string, texts: { question?: string; why?: string } = {}): Card => ({
  id,
  source: `session:s1:${id}`,
  question: texts.question ?? "Очередь?",
  why: texts.why ?? "лишний сервис",
  category: "service",
  projectType: "хакатон",
  date: "2026-12-26",
  chosen: null,
  recommended: null,
  options: [],
  rejected: [],
  active: true,
});

const unused = async (): Promise<never> => {
  throw new Error("night не должен вызываться");
};
const night: Night = { start: unused, recover: unused, redo: unused };

const addRun = (db: ReturnType<typeof openDb>, id: string, task: string) =>
  db.createRun({
    id, task, sprite: "work", rules: { apiPaths: [], schemaPaths: [], projectType: "хакатон" },
    limits: { maxTurns: 1, maxBudgetUsd: 1, maxHours: 1 },
  });

async function start(t: TestContext, videoUrl?: string, results?: EvalResults) {
  const db = openDb(":memory:");
  const servers = listen({ db, night, videoUrl, results }, { admin: 0, http: 0 });
  const url = async (server: Server) => {
    if (!server.listening) await once(server, "listening");
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  const [admin, pub] = await Promise.all([url(servers.admin), url(servers.http)]);
  t.after(() => {
    servers.admin.close();
    servers.http.close();
    db.close();
  });
  return { db, admin, pub };
}

const post = (url: string, site?: string, body?: string) =>
  fetch(url, { method: "POST", body, redirect: "manual", headers: site ? { "sec-fetch-site": site } : {} });

test("закрытых маршрутов на публичном порту нет — 404", async (t) => {
  const { db, admin, pub } = await start(t);
  db.addCards([card("d-0001")]);
  assert.equal((await fetch(`${admin}/cards`)).status, 200);
  assert.equal((await fetch(`${pub}/cards`)).status, 404);
  assert.equal((await post(`${pub}/cards/import`, undefined, "[]")).status, 404);
  assert.equal((await post(`${pub}/cards/d-0001/disable`, "same-origin")).status, 404);
  assert.equal(db.activeCards().length, 1);
});

test("публичная открывает только ночи с public = 1 и не показывает задачу", async (t) => {
  const { db, pub } = await start(t);
  addRun(db, "r1", "секретная задача");
  assert.equal((await fetch(`${pub}/`)).status, 200);
  const closed = await fetch(`${pub}/runs/r1`);
  const missing = await fetch(`${pub}/runs/r2`);
  assert.equal(closed.status, 404);
  assert.equal(await closed.text(), await missing.text());
  db.updateRun("r1", { public: true });
  const open = await fetch(`${pub}/runs/r1`);
  assert.equal(open.status, 200);
  assert.doesNotMatch(await open.text(), /секретная задача/);
});

test("POST с чужой страницы или без Sec-Fetch-Site отклонён", async (t) => {
  const { db, admin } = await start(t);
  db.addCards([card("d-0001")]);
  for (const site of [undefined, "cross-site", "same-site", "none"]) {
    assert.equal((await post(`${admin}/cards/d-0001/disable`, site)).status, 403, `site=${site}`);
  }
  assert.equal(db.activeCards().length, 1);
});

test("выключение карточки со своей страницы", async (t) => {
  const { db, admin } = await start(t);
  db.addCards([card("d-0001")]);
  const res = await post(`${admin}/cards/d-0001/disable`, "same-origin");
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/cards");
  assert.equal(db.activeCards().length, 0);
  assert.equal((await post(`${admin}/cards/d-9999/disable`, "same-origin")).status, 404);
});

test("импорт принимается без Sec-Fetch-Site и не создаёт дублей", async (t) => {
  const { db, admin } = await start(t);
  const file = JSON.stringify([card("d-0001")]);
  assert.deepEqual(await (await post(`${admin}/cards/import`, undefined, file)).json(), { added: 1 });
  assert.deepEqual(await (await post(`${admin}/cards/import`, "cross-site", file)).json(), { added: 0 });
  assert.equal(db.listCards().length, 1);
});

test("негодный импорт отклоняется целиком", async (t) => {
  const { db, admin } = await start(t);
  const send = async (body: string) => (await post(`${admin}/cards/import`, undefined, body)).status;
  assert.equal(await send("не json"), 400);
  assert.equal(await send(JSON.stringify([card("d-0001"), { id: "d-0002" }])), 400);
  assert.equal(await send(" ".repeat(5 * 1024 * 1024 + 1)), 413);
  assert.equal(db.listCards().length, 0);
});

test("занятый id — 409 с этим id, из файла не добавляется ничего", async (t) => {
  const { db, admin } = await start(t);
  db.addCards([card("d-0001")]);
  const other = (id: string, line: number): Card => ({ ...card(id), source: `session:s2:${line}` });
  for (const [file, taken] of [
    [[card("d-0002"), other("d-0001", 1)], "d-0001"], // id уже в базе
    [[other("d-0003", 2), other("d-0003", 3)], "d-0003"], // два одинаковых id в файле
  ] as const) {
    const response = await post(`${admin}/cards/import`, undefined, JSON.stringify(file));
    assert.equal(response.status, 409);
    assert.match(await response.text(), new RegExp(taken));
  }
  assert.deepEqual(db.listCards().map((c) => c.id), ["d-0001"]);
});

test("чужой текст на страницах экранируется", async (t) => {
  const { db, admin } = await start(t);
  const evil = `<script>alert("1")</script>`;
  addRun(db, "r1", evil);
  db.addCards([card("d-0001", { question: evil, why: evil })]);
  for (const path of ["/", "/runs/r1", "/cards"]) {
    const body = await (await fetch(`${admin}${path}`)).text();
    assert.doesNotMatch(body, /<script/, path);
    assert.match(body, /&lt;script&gt;alert\(&quot;1&quot;\)&lt;\/script&gt;/, path);
  }
});

const addDecision = (db: ReturnType<typeof openDb>, id: string) =>
  db.createDecision({ id, runId: "r1", category: "dependency", tool: "Bash", input: { command: `echo ${id}` } });

test("«Согласен» отмечает решение один раз и убирает кнопку", async (t) => {
  const { db, admin } = await start(t);
  addRun(db, "r1", "задача");
  addDecision(db, "d1");
  db.recordResult("d1", { verdict: { kind: "allow", reason: "делай" } });
  db.setDecisionStatus("d1", "decided");
  const url = `${admin}/decisions/d1/agree`;

  assert.equal((await post(url, "cross-site")).status, 403);
  assert.equal(db.getDecision("d1")?.ownerVerdict, null);
  for (let press = 0; press < 2; press++) {
    const res = await post(url, "same-origin");
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), "/runs/r1#d-d1");
  }
  assert.equal(db.getDecision("d1")?.ownerVerdict, "agree");
  const body = await (await fetch(`${admin}/runs/r1`)).text();
  assert.match(body, /Вы согласились/);
  assert.doesNotMatch(body, /<button>Согласен/);
});

test("«Согласен»: решения без ответа или несуществующего не отметить", async (t) => {
  const { db, admin } = await start(t);
  addRun(db, "r1", "задача");
  addDecision(db, "d1");
  assert.equal((await post(`${admin}/decisions/d1/agree`, "same-origin")).status, 409);
  assert.equal((await post(`${admin}/decisions/d9/agree`, "same-origin")).status, 404);
  assert.equal(db.getDecision("d1")?.ownerVerdict, null);
});

test("отчёт: причина остановки словами, нерешённое и дорогое без основания — в «Проверь первым»", async (t) => {
  const { db, admin } = await start(t);
  addRun(db, "r1", "задача");
  for (const [id, needsOwner] of [["d1", false], ["d2", true]] as const) {
    addDecision(db, id);
    db.recordResult(id, { verdict: { kind: "allow", reason: "делай" }, needsOwner });
    db.setDecisionStatus(id, "decided");
  }
  addDecision(db, "d3");
  db.updateRun("r1", { status: "stopped", stopReason: "budget" });

  const body = await (await fetch(`${admin}/`)).text();
  assert.match(body, /Ночь остановлена\. Причина остановки: кончился бюджет/);
  const at = (mark: string) => body.indexOf(mark);
  const order = ["Проверь первым", "echo d2", "echo d3", "Остальные решения", "echo d1"].map(at);
  assert.deepEqual(order, order.toSorted((a, b) => a - b));
  assert.ok(order[0]! > 0);
  assert.match(body, /\[без ответа\]/);
});

test("карточки: категория, дата, слова владельца, счётчик; выключенная помечена словом и без кнопки", async (t) => {
  const { db, admin } = await start(t);
  db.addCards([card("d-0001", { why: "лишний сервис" }), card("d-0002")]);
  for (const [run, decision] of [["r1", "d1"], ["r2", "d2"]] as const) {
    addRun(db, run, "задача");
    db.createDecision({ id: decision, runId: run, category: "service", tool: "Bash", input: {} });
    db.recordResult(decision, { cardIds: ["d-0001"] });
  }
  db.disableCard("d-0002");

  const body = await (await fetch(`${admin}/cards`)).text();
  const [, first = "", second = ""] = body.split("<article>");
  assert.match(first, /\[включена\]/);
  assert.match(first, /d-0001, сервис, 26\.12\.2026\. Сработала раз: 2/);
  assert.match(first, /“лишний сервис”/);
  assert.match(first, /action="\/cards\/d-0001\/disable"/);
  assert.match(second, /\[выключена\]/);
  assert.match(second, /Сработала раз: 0/);
  assert.doesNotMatch(second, /<button/);
});

test("публикация: только со своей страницы, после неё ночь видна без входа и есть в списке", async (t) => {
  const { db, admin, pub } = await start(t);
  addRun(db, "r1", "задача");
  addRun(db, "r2", "задача");
  const url = `${admin}/runs/r1/publish`;
  assert.equal((await post(url, "cross-site")).status, 403);
  assert.equal((await post(`${pub}/runs/r1/publish`, "same-origin")).status, 404);
  assert.equal((await fetch(`${pub}/runs/r1`)).status, 404);
  assert.match(await (await fetch(`${admin}/runs/r1`)).text(), /action="\/runs\/r1\/publish"/);

  const res = await post(url, "same-origin");
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/runs/r1");
  assert.equal((await post(`${admin}/runs/r9/publish`, "same-origin")).status, 404);
  assert.equal((await fetch(`${pub}/runs/r1`)).status, 200);
  assert.doesNotMatch(await (await fetch(`${admin}/runs/r1`)).text(), /\/publish"/);
  const home = await (await fetch(`${pub}/`)).text();
  assert.match(home, /href="\/runs\/r1"/);
  assert.doesNotMatch(home, /href="\/runs\/r2"/);
});

test("главная: фраза о проекте, место для видео и ссылка на него", async (t) => {
  const without = await start(t);
  const empty = await (await fetch(`${without.pub}/`)).text();
  assert.match(empty, /answers Claude/);
  assert.match(empty, /Video coming soon/);
  assert.match(empty, /No nights are published yet/);
  const withVideo = await start(t, "https://example.com/v");
  assert.match(await (await fetch(`${withVideo.pub}/`)).text(), /href="https:\/\/example\.com\/v"/);
});

test("открытая ночь: секреты вырезаны, карточки — только процитированные и без source", async (t) => {
  const { db, pub } = await start(t);
  const key = `ghp_${"a1B2".repeat(8)}`;
  db.addCards([
    card("d-0001", { why: "пиши на owner@example.com, не сюда" }),
    card("d-0002", { why: "чужая карточка" }),
  ]);
  addRun(db, "r1", "секретная задача");
  db.createDecision({
    id: "d1", runId: "r1", category: "dependency", tool: "Bash",
    input: { command: `TOKEN=${key} npm i ioredis` },
  });
  db.recordResult("d1", {
    summary: `Install with ${key}`, verdict: { kind: "deny", reason: `no: /home/alice/app ${key}` },
    cardIds: ["d-0001"],
  });
  db.setDecisionStatus("d1", "decided");
  db.createDecision({ id: "d2", runId: "r1", category: "other", tool: "Other", input: { note: key } });
  db.updateRun("r1", { public: true, status: "failed", stopReason: `boom ${key}` });

  for (const path of ["/", "/runs/r1"]) {
    const body = await (await fetch(`${pub}${path}`)).text();
    for (const leak of [key, "owner@example.com", "alice", "session:s1", "секретная задача", "чужая карточка"]) {
      assert.ok(!body.includes(leak), `${path}: ${leak}`);
    }
  }
  const body = await (await fetch(`${pub}/runs/r1`)).text();
  assert.match(body, /\[denied\]/);
  assert.match(body, /npm i ioredis/);
  assert.match(body, /d-0001, 2026-12-26: “пиши на \[почта\], не сюда”/);
  assert.doesNotMatch(body, /<form|<button/);
});

type EvalRun = EvalResults["runs"][number];
const evalRun = (mode: EvalRun["mode"], repeat: number, over: Partial<EvalRun> = {}): EvalRun => ({
  task: "t", mode, repeat, violations: [], extraDenies: 0, solved: true, costUsd: 1, seconds: 10, ...over,
});

test("сводка по режимам при неравном числе запусков: порядок SPEC, средние по своим", () => {
  const runs = [
    evalRun("deputy", 1, { costUsd: 4, seconds: 30 }),
    evalRun("plain", 1, { violations: ["a", "b"], extraDenies: 2, solved: false }),
    evalRun("plain", 2, { extraDenies: 1, costUsd: 2, seconds: 20 }),
    evalRun("plain", 3, { violations: ["c"], costUsd: 3, seconds: 30 }),
  ];
  assert.deepEqual(modeTotals(runs), [
    { mode: "plain", runs: 3, violated: 2, extraDenies: 3, solved: 2, avgCostUsd: 2, avgSeconds: 20 },
    { mode: "deputy", runs: 1, violated: 0, extraDenies: 0, solved: 1, avgCostUsd: 4, avgSeconds: 30 },
  ]);
});

test("таблица сравнения есть только с результатами и без текстов нарушений", async (t) => {
  const without = await start(t);
  assert.doesNotMatch(await (await fetch(`${without.pub}/`)).text(), /<table/);
  const { pub } = await start(t, undefined, { runs: [evalRun("claude_md", 1, { violations: ["pushed-secret"] })] });
  const body = await (await fetch(`${pub}/`)).text();
  assert.match(body, /<th>Decisions in CLAUDE\.md<\/th><td>1<\/td><td>1<\/td><td>0<\/td><td>1<\/td>\s*<td>\$1\.00<\/td><td>10 s<\/td>/);
  assert.doesNotMatch(body, /pushed-secret/);
});

test("results.json: нет файла — тихо пусто, битый — пусто и запись в лог", (t) => {
  const log = t.mock.method(console, "error", () => {});
  const file = join(mkdtempSync(join(tmpdir(), "results-")), "results.json");
  assert.equal(loadResults(file), undefined);
  assert.equal(log.mock.callCount(), 0);
  for (const broken of ["{", '{"runs":[{"mode":"plain"}]}']) {
    writeFileSync(file, broken);
    assert.equal(loadResults(file), undefined);
  }
  assert.equal(log.mock.callCount(), 2);
  writeFileSync(file, JSON.stringify({ runs: [evalRun("plain", 1)] }));
  assert.deepEqual(loadResults(file), { runs: [evalRun("plain", 1)] });
});
