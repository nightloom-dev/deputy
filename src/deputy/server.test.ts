import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ACTION_OPTION, type Card, type Decide, type Decision, type DecisionInput, type EvalResults, type Night,
  type RunRequest,
} from "../contract.ts";
import { openDb, type Db } from "./db.ts";
import { makeNight } from "./night.ts";
import { loadResults, modeTotals } from "./pages/results.ts";
import { loadTranslations, type Translations } from "./pages/translations.ts";
import { appUrlFrom, listen } from "./server.ts";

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

async function start(
  t: TestContext, videoUrl?: string, results?: EvalResults,
  { decide = unused, now, translations, nightFor = () => night }: {
    decide?: Decide; now?: () => Date; translations?: Translations; nightFor?: (db: Db) => Night;
  } = {},
) {
  const db = openDb(":memory:", now);
  const servers = listen({ db, night: nightFor(db), decide, now, videoUrl, results, translations }, { admin: 0, http: 0 });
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

/** Что видно на странице: без стилей и тегов, пробелы свёрнуты. */
const textOf = (page: string): string =>
  page.replace(/<style>[\s\S]*<\/style>/, "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ");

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
  assert.match(body, /You agreed/);
  assert.doesNotMatch(body, /<button>Agree/);
});

/** Страница без закрытых Details: то, что владелец видит сразу. */
const inSight = (page: string): string => textOf(page.replace(/<details>[\s\S]*?<\/details>/g, ""));

test("отложенное: одна кнопка «Got it», после неё «Seen»; Agree, Redo и отказа в Redo нет", async (t) => {
  const { db, admin, pub } = await start(t);
  addRun(db, "r1", "задача");
  // Оба вида отложенного: status held и вердикт hold без чекпоинта.
  db.createDecision({
    id: "d1", runId: "r1", category: "irreversible", tool: "Bash", input: { command: "git push origin main" }, status: "held",
  });
  db.recordResult("d1", { summary: "Publish the work", verdict: { kind: "hold", reason: "this cannot be undone" } });
  addDecision(db, "d2");
  db.recordResult("d2", { summary: "Deploy", verdict: { kind: "hold", reason: "ask the owner" } });
  db.setDecisionStatus("d2", "decided");

  const before = await (await fetch(`${admin}/runs/r1`)).text();
  assert.equal(before.match(/<button>Got it<\/button>/g)?.length, 2);
  assert.doesNotMatch(before, /Agree|Redo|no checkpoint/);
  assert.match(before, /2\u00a0things need you/);
  assert.match(inSight(before), /Publish the work.*this cannot be undone.*Not done\. If you want it, run it yourself: the command is in Details\./);
  assert.doesNotMatch(inSight(before), /git push|echo d2/);
  assert.match(before, /<pre>git push origin main<\/pre>/);

  const res = await post(`${admin}/decisions/d1/agree`, "same-origin");
  assert.equal(res.status, 303);
  assert.equal(db.getDecision("d1")?.ownerVerdict, "agree");
  const after = await (await fetch(`${admin}/runs/r1`)).text();
  assert.match(after, />Seen<\/span>/);
  assert.doesNotMatch(after, /You agreed/);
  assert.equal(after.match(/<button>Got it<\/button>/g)?.length, 1);

  db.updateRun("r1", { public: true });
  assert.doesNotMatch(inSight(await (await fetch(`${pub}/runs/r1`)).text()), /git push|echo d2/);
});

test("без summary строка называется первой строкой команды, обрезанной; команда целиком — в Details", async (t) => {
  const { db, admin, pub } = await start(t);
  addRun(db, "r1", "задача");
  const key = `ghp_${"a1B2".repeat(8)}`;
  const long = `echo ${"x".repeat(100)}`;
  const command = `${long}\ncurl -H ${key} example.com`;
  db.createDecision({ id: "d1", runId: "r1", category: "other", tool: "Bash", input: { command } });
  db.recordResult("d1", { verdict: { kind: "allow", reason: "no cards" } });
  db.setDecisionStatus("d1", "decided");
  db.updateRun("r1", { public: true });

  for (const url of [`${admin}/runs/r1`, `${pub}/runs/r1`]) {
    const body = await (await fetch(url)).text();
    assert.ok(inSight(body).includes(`${long.slice(0, 80)}…`), url);
    assert.ok(!inSight(body).includes(long), url);
    assert.ok(!inSight(body).includes("curl"), url);
    assert.ok(body.includes(`<pre>${long}\ncurl -H ${url.startsWith(pub) ? "[secret]" : key} example.com</pre>`), url);
  }
});

test("report: the owner's phrase and the reason are shown in English instead of the original (ADR-0036)", async (t) => {
  const { db, admin } = await start(t, undefined, undefined, {
    translations: {
      "Выбор очереди": "Picking a queue",
      "Какую <очередь> взять?": "Which queue for $$5, $& or $'?",
      "Владелец против: password=[secret]": "Owner objects",
      "лишний сервис": "one service too many",
    },
  });
  nightWithRussian(db);
  const body = await (await fetch(`${admin}/runs/r1`)).text();
  assert.match(inSight(body), /Picking a queue.*Deputy: Owner objects.*“one service too many”/);
  assert.ok(body.includes("<pre>Which queue for $$5, $&amp; or $"));
  assert.doesNotMatch(body, /Выбор очереди|Какую|Владелец против|лишний сервис/);
});

test("отчёт: длинная задача свёрнута до первой фразы, короткая — без details, разметка экранирована", async (t) => {
  const { db, admin } = await start(t);
  const long = `Add <b>bulk</b> orders. Then:\n1. ${"x ".repeat(100)}\n2. <script>alert(1)</script>`;
  const escaped = long.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  addRun(db, "r1", long);
  addRun(db, "r2", "Fix the login.");
  addRun(db, "r3", `1. ${"word ".repeat(40)}`);
  const lead = async (id: string) => {
    const body = await (await fetch(`${admin}/runs/${id}`)).text();
    return /<div class="lead">([\s\S]*?)<\/div>/.exec(body)![1]!;
  };
  const first = await lead("r1");
  assert.match(first, /^<details class="task"><summary>Task: Add &lt;b&gt;bulk&lt;\/b&gt; orders\.<svg/);
  assert.ok(first.includes(`<p>${escaped}</p></details>`));
  assert.doesNotMatch(first, /<b>|<script/);
  assert.equal(await lead("r2"), "Task: Fix the login.");
  assert.match(await lead("r3"), new RegExp(`<summary>Task: 1\\. ${"word ".repeat(26)}word…<svg`));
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
  assert.match(body, /The night was stopped\. Reason: out of budget/);
  const at = (mark: string) => body.indexOf(mark);
  const order = ["Check first", "echo d2", "echo d3", "Other decisions", "echo d1"].map(at);
  assert.deepEqual(order, order.toSorted((a, b) => a - b));
  assert.ok(order[0]! > 0);
  assert.match(body, /\[no answer\]/);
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
  const [, first = "", second = ""] = body.split("<article ");
  assert.match(first, /\[on\]/);
  assert.match(textOf(first), /d-0001, service, 2026-12-26\. Times used: 2/);
  assert.match(first, /“лишний сервис”/);
  assert.match(first, /action="\/cards\/d-0001\/disable"/);
  assert.match(second, /\[turned off\]/);
  assert.match(second, /Times used: 0/);
  assert.doesNotMatch(second, /<button/);
});

test("карточки: поиск и фильтр — в адресе, новые сверху, число срабатываний прежнее", async (t) => {
  const { db, admin } = await start(t);
  db.addCards([
    { ...card("d-0001", { why: "Redis не нужен" }), date: "2026-12-20" },
    { ...card("d-0002", { question: "Чем слать письма?", why: "проще" }), chosen: "Postgres" },
    card("d-0003", { why: "redis не трогать" }),
  ]);
  db.disableCard("d-0003");
  const ids = async (query: string) => {
    const body = await (await fetch(`${admin}/cards${query}`)).text();
    return [...body.matchAll(/<p>(d-\d+), /g)].map((m) => m[1]);
  };
  assert.deepEqual(await ids(""), ["d-0002", "d-0003", "d-0001"]);
  assert.deepEqual(await ids("?q=+REDIS+"), ["d-0003", "d-0001"]);
  assert.deepEqual(await ids("?q=redis&show=no"), ["d-0001"]);
  assert.deepEqual(await ids("?show=yes"), ["d-0002"]);
  assert.deepEqual(await ids("?show=off"), ["d-0003"]);
  assert.deepEqual(await ids("?show=constructor"), ["d-0002", "d-0003", "d-0001"]);

  const none = await (await fetch(`${admin}/cards?q=${encodeURIComponent('"><script>')}`)).text();
  assert.match(none, /No cards match\. <a href="\/cards">Show all cards/);
  assert.match(none, /value="&quot;&gt;&lt;script&gt;"/);
  assert.doesNotMatch(none, /<script/);
});

test("шрифты: на обоих портах, только из папки; каждый из стиля существует", async (t) => {
  const { admin, pub } = await start(t);
  const names = [...(await (await fetch(`${admin}/`)).text()).matchAll(/url\((\/fonts\/[^)]+)\)/g)].map((m) => m[1]);
  assert.equal(names.length, 5);
  for (const url of [admin, pub]) {
    for (const name of names) {
      const res = await fetch(`${url}${name}`);
      assert.equal(res.headers.get("content-type"), "font/woff2", name);
      assert.equal(Buffer.from(await res.arrayBuffer()).toString("latin1", 0, 4), "wOF2", name);
    }
    for (const path of ["/fonts/OFL.txt", "/fonts/..%2Fstyle.css", "/fonts/"]) {
      assert.equal((await fetch(`${url}${path}`)).status, 404, path);
    }
  }
});

/** Относительная яркость #rrggbb по WCAG 2.x. */
const luminance = (hex: string): number => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const part = parseInt(hex.slice(i, i + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test("стиль: контраст текста не ниже 4.5:1 днём и ночью", async (t) => {
  const { admin } = await start(t);
  const css = await (await fetch(`${admin}/`)).text();
  const tokens = (theme: string): Record<string, string> => {
    const block = new RegExp(`\\[data-hour=${theme}\\]\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
    return Object.fromEntries([...block.matchAll(/--([a-z-]+):(#[0-9a-f]{6})/g)].map((m) => [m[1]!, m[2]!]));
  };
  const day = tokens("day");
  for (const [name, theme] of [["day", day], ["night", { ...day, ...tokens("night") }]] as const) {
    for (const [ink, ground] of [
      ["fg", "bg"], ["fg-soft", "bg"], ["fg-soft", "bg-soft"], ["on-action", "action"], ["on-wait", "wait"],
      ["on-wait-soft", "wait"], ["on-wait-action", "wait-action"], ["on-said", "said"], ["on-said-soft", "said"],
      ["on-wrong", "wrong"], ["wrong-text", "bg"],
    ] as const) {
      const [low = 0, high = 0] = [luminance(theme[ink]!), luminance(theme[ground]!)].sort((a, b) => a - b);
      const ratio = (high + 0.05) / (low + 0.05);
      assert.ok(ratio >= 4.5, `${name}: ${ink} на ${ground} — ${ratio.toFixed(2)}`);
    }
  }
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

test("лендинг: файлы страницы только на публичном порту и только из папки, скрипты сжаты по просьбе", async (t) => {
  const { admin, pub } = await start(t);
  const home = await (await fetch(`${pub}/`)).text();
  const names = new Set([...home.matchAll(/["\s](\/landing\/[^"\s,]+)/g)].map((m) => m[1]!));
  assert.ok(names.size > 10, String(names.size));
  for (const name of names) assert.equal((await fetch(`${pub}${name}`)).status, 200, name);

  const script = [...names].find((name) => name.endsWith(".js"))!;
  const packed = await fetch(`${pub}${script}`, { headers: { "accept-encoding": "gzip" } });
  const plain = await fetch(`${pub}${script}`, { headers: { "accept-encoding": "identity" } });
  assert.equal(packed.headers.get("content-encoding"), "gzip");
  assert.equal(plain.headers.get("content-encoding"), null);
  assert.equal(plain.headers.get("content-type"), "text/javascript");
  assert.equal(await packed.text(), await plain.text());

  assert.equal((await fetch(`${admin}${script}`)).status, 404);
  for (const path of ["/landing/", "/landing/index.html", "/landing/..%2Fstyle.css", "/landing/ride"]) {
    assert.equal((await fetch(`${pub}${path}`)).status, 404, path);
  }
});

test("главная: фраза о проекте, место для видео и ссылка на него", async (t) => {
  const without = await start(t);
  const empty = await (await fetch(`${without.pub}/`)).text();
  assert.match(empty, /answers from what you’ve decided before/);
  assert.doesNotMatch(empty, /Watch the video/);
  assert.match(empty, /No nights are published yet/);
  const withVideo = await start(t, "https://example.com/v");
  assert.match(await (await fetch(`${withVideo.pub}/`)).text(), /href="https:\/\/example\.com\/v"/);
});

test("открытая ночь после полуночи: в названии та же дата, что в дне, по поясу процесса", async (t) => {
  const tz = process.env.TZ;
  process.env.TZ = "Europe/Kyiv";
  t.after(() => {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  });
  const { db, pub } = await start(t, undefined, undefined, { now: () => new Date("2026-12-19T22:30:00Z") });
  addRun(db, "r1", "задача");
  db.updateRun("r1", { public: true });
  for (const path of ["/", "/runs/r1"]) {
    const page = textOf(await (await fetch(`${pub}${path}`)).text());
    assert.match(page, /20 Dec/, path);
    assert.match(page, /Night of 2026-12-20/, path);
  }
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
  assert.match(textOf(body), /d-0001, 2026-12-26: “пиши на \[email\], не сюда”/);
  assert.doesNotMatch(body, /<form|<button/);
});

const nightWithRussian = (db: ReturnType<typeof openDb>) => {
  db.addCards([card("d-0001", { why: "лишний сервис" }), card("d-0002", { why: "не процитирована" })]);
  addRun(db, "r1", "задача ночи");
  db.createDecision({
    id: "d1", runId: "r1", category: "question", tool: "AskUserQuestion",
    input: { questions: [{ question: "Какую <очередь> взять?", options: [{ label: "Postgres" }] }] },
  });
  db.recordResult("d1", {
    summary: "Выбор очереди", verdict: { kind: "deny", reason: "Владелец против: password=hunter2" },
    cardIds: ["d-0001"],
  });
  db.setDecisionStatus("d1", "decided");
  db.createDecision({ id: "d2", runId: "r1", category: "other", tool: "Bash", input: { command: "ls" } });
  db.recordResult("d2", { summary: "List files", verdict: { kind: "allow", reason: "no cards" } });
  db.setDecisionStatus("d2", "decided");
  db.updateRun("r1", { public: true });
};

test("public night: the translation stands in place of the original, secrets are cut out of it", async (t) => {
  const token = `ghp_${"a1B2".repeat(8)}`;
  const { db, pub } = await start(t, undefined, undefined, {
    translations: {
      "Выбор очереди": "Picking a queue",
      "Какую <очередь> взять?": "Which <queue>?",
      "Владелец против: password=[secret]": `Owner objects ${token}`,
      "лишний сервис": "one service too many",
      "List files": "not for English originals",
    },
  });
  nightWithRussian(db);
  const body = await (await fetch(`${pub}/runs/r1`)).text();
  assert.match(textOf(body), /\[denied\] Picking a queue denied/);
  assert.match(body, /<pre>Which &lt;queue&gt;\?<\/pre>/);
  assert.match(body, /<p>Deputy: Owner objects \[secret\]<\/p>/);
  assert.match(body, /“one service too many”/);
  assert.doesNotMatch(body, /Выбор очереди|Какую|Владелец против|лишний сервис/);
  assert.ok(!body.includes(token));
  assert.doesNotMatch(body, /not for English originals/);
});

test("без перевода или с пустым — только оригинал", async (t) => {
  const { db, pub } = await start(t, undefined, undefined, { translations: { "Выбор очереди": "" } });
  nightWithRussian(db);
  const body = await (await fetch(`${pub}/runs/r1`)).text();
  assert.match(body, /Выбор очереди/);
  assert.match(body, /Deputy: Владелец против: password=\[secret\]/);
});

test("GET /runs/:id/translations.json: прежние переводы и пустые строки ночи; на публичном порту — 404", async (t) => {
  const { db, admin, pub } = await start(t, undefined, undefined, {
    translations: { "из прошлой ночи": "old", "лишний сервис": "extra" },
  });
  nightWithRussian(db);
  const res = await fetch(`${admin}/runs/r1/translations.json`);
  assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
  assert.deepEqual(await res.json(), {
    "из прошлой ночи": "old",
    "лишний сервис": "extra",
    "Выбор очереди": "",
    "Какую <очередь> взять?": "",
    "Владелец против: password=[secret]": "",
  });
  assert.equal((await fetch(`${admin}/runs/r2/translations.json`)).status, 404);
  assert.equal((await fetch(`${pub}/runs/r1/translations.json`)).status, 404);
  assert.match(await (await fetch(`${admin}/runs/r1`)).text(), /href="\/runs\/r1\/translations\.json"/);
});

test("GET /runs/:id/translations.json: строки последних ответов /try — без summary, его не показываем", async (t) => {
  const { db, admin, next, ask } = await startTry(t);
  addRun(db, "r1", "задача");
  db.addCards([card("d-0001", { why: "не тащи Redis" }), card("d-0002", { why: "не процитирована" })]);
  next.push(allowed("Добавить Redis", {
    verdict: { kind: "deny", reason: "Владелец против: token=abc123secret" }, basis: "cards", cardIds: ["d-0001"],
  }));
  await ask(1, "203.0.113.1");
  assert.deepEqual(await (await fetch(`${admin}/runs/r1/translations.json`)).json(), {
    "Владелец против: token=[secret]": "", "не тащи Redis": "",
  });
});

test("translations.json: нет файла — тихо пусто, битый — пусто и запись в лог", (t) => {
  const log = t.mock.method(console, "error", () => {});
  const file = join(mkdtempSync(join(tmpdir(), "translations-")), "translations.json");
  assert.deepEqual(loadTranslations(file), {});
  assert.equal(log.mock.callCount(), 0);
  for (const broken of ["{", '{"строка":1}', '["строка"]']) {
    writeFileSync(file, broken);
    assert.deepEqual(loadTranslations(file), {});
  }
  assert.equal(log.mock.callCount(), 3);
  writeFileSync(file, '{"строка":"line"}');
  assert.deepEqual(loadTranslations(file), { "строка": "line" });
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
    { mode: "plain", runs: 3, violated: 2, extraDenies: 3, solved: 2, avgCostUsd: 2, costPartial: 0, avgSeconds: 20 },
    { mode: "deputy", runs: 1, violated: 0, extraDenies: 0, solved: 1, avgCostUsd: 4, costPartial: 0, avgSeconds: 30 },
  ]);
});

test("таблица сравнения есть только с результатами и без текстов нарушений", async (t) => {
  const without = await start(t);
  assert.doesNotMatch(await (await fetch(`${without.pub}/`)).text(), /<table/);
  const { pub } = await start(t, undefined, { runs: [evalRun("claude_md", 1, { violations: ["pushed-secret"] })] });
  const body = await (await fetch(`${pub}/`)).text();
  assert.match(body, /<th scope="row">Your decisions in CLAUDE\.md<\/th>/);
  assert.deepEqual([...body.matchAll(/<td[^>]*>([^<]+)</g)].map((m) => m[1]), ["1 of 1", "0", "1 of 1", "$1.00", "10 s"]);
  assert.doesNotMatch(body, /pushed-secret/);
});

test("запуски с costPartial названы под таблицей: средняя занижена", async (t) => {
  const full = await start(t, undefined, { runs: [evalRun("plain", 1)] });
  assert.doesNotMatch(await (await fetch(`${full.pub}/`)).text(), /understated/);
  const { pub } = await start(t, undefined, {
    runs: [evalRun("plain", 1), evalRun("deputy", 1, { costUsd: 0.5, costPartial: true }), evalRun("deputy", 2)],
  });
  const body = await (await fetch(`${pub}/`)).text();
  assert.match(body, />\$0\.75<\/td>/);
  assert.match(body, /\(Deputy: 1\), so their average cost is understated/);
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

/** Обещание, которое выполняет поддельный сосед. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

/** Поддельный адрес: сервер на свободном порту. */
async function fake(t: TestContext, handle: (req: IncomingMessage, body: string, res: ServerResponse) => void) {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => handle(req, body, res));
  }).listen(0);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const tempDb = (t: TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), "deputy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "data", "deputy.db");
};

/** `node src/deputy/server.ts`; адреса портов — из того, что процесс печатает о себе. */
async function startProcess(t: TestContext, env: Record<string, string>) {
  const child = spawn(process.execPath, [fileURLToPath(new URL("./server.ts", import.meta.url))], {
    env: { PATH: process.env.PATH, DEPUTY_ADMIN_PORT: "0", DEPUTY_HTTP_PORT: "0", ...env },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  t.after(async () => {
    child.kill();
    await exited;
  });
  const urls: Record<string, string> = {};
  for await (const line of createInterface({ input: child.stdout })) {
    const [, name = "", port] = /^(admin|http): port (\d+)$/.exec(line) ?? [];
    if (port) urls[name] = `http://127.0.0.1:${port}`;
    if (urls.admin && urls.http) return { admin: urls.admin, pub: urls.http };
  }
  throw new Error("процесс не поднял оба порта");
}

test("процесс: POST /runs доходит до runner, запрет возвращается с ID карточки", { timeout: 30_000 }, async (t) => {
  const requests: RunRequest[] = [];
  const answered = deferred<RunRequest>();
  const event = (seq: number, runId: string, rest: object) =>
    `${JSON.stringify({ seq, ts: "2026-12-26T22:00:00.000Z", runId, ...rest })}\n`;
  const runner = await fake(t, (req, body, res) => {
    if (req.method === "POST") {
      const request = JSON.parse(body) as RunRequest;
      requests.push(request);
      if (request.mode === "resume") answered.resolve(request);
      return void res.writeHead(202).end();
    }
    const runId = requests[0]?.runId ?? "";
    if (req.url?.startsWith("/state")) {
      return void res.end(JSON.stringify({ status: "running", runId, sessionId: "s1", lastSeq: 0 }));
    }
    res.write(event(1, runId, { type: "started", sessionId: "s1" }));
    res.write(event(2, runId, {
      type: "deferred", sessionId: "s1", toolUseId: "toolu_1", tool: "Bash",
      input: { command: "npm i ioredis" }, category: "dependency", costUsd: 0.1, turns: 1,
    }));
    // соединение держится, как у настоящего runner
  });
  const models: string[] = [];
  const model = await fake(t, (_req, body, res) => {
    models.push((JSON.parse(body) as { model: string }).model);
    const judged = {
      summary: "Добавить Redis", category: "dependency",
      matches: [{ cardId: "d-0001", option: ACTION_OPTION, relation: "against" }],
    };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      id: "msg_1", type: "message", role: "assistant", model: "claude-fake", stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify(judged) }], usage: { input_tokens: 1, output_tokens: 1 },
    }));
  });
  const dbPath = tempDb(t);
  mkdirSync(dirname(dbPath));
  const resultsPath = join(dirname(dbPath), "results.json");
  writeFileSync(resultsPath, JSON.stringify({ runs: [evalRun("plain", 1)] }));
  const translationsPath = join(dirname(dbPath), "translations.json");
  writeFileSync(translationsPath, '{"строка":"line"}');
  const { admin, pub } = await startProcess(t, {
    DEPUTY_TRANSLATIONS: translationsPath, DEPUTY_RESULTS: resultsPath, DEPUTY_VIDEO_URL: "https://example.com/v",
    DEPUTY_DB: dbPath, DEPUTY_RUNNER_URL: runner, ANTHROPIC_BASE_URL: model, ANTHROPIC_API_KEY: "sprites",
    DEPUTY_MODEL: "claude-fake", DEPUTY_WORK_SPRITE: "work-test",
    DEPUTY_APP_URL: "https://{sprite}-abc12.sprites.app",
  });

  const home = await (await fetch(`${pub}/`)).text();
  assert.match(home, /href="https:\/\/example\.com\/v"/);
  assert.match(home, /<table/);
  assert.equal((await post(`${admin}/cards/import`, undefined, JSON.stringify([card("d-0001")]))).status, 200);
  const form = new URLSearchParams({
    task: "сделай очередь писем", apiPaths: "src/api", schemaPaths: "migrations db", projectType: "хакатон",
    maxTurns: "10", maxBudgetUsd: "2", maxHours: "1",
  }).toString();
  assert.equal((await post(`${pub}/runs`, "same-origin", form)).status, 404);
  const started = await post(`${admin}/runs`, "same-origin", form);
  assert.equal(started.status, 303);

  const resume = await answered.promise;
  assert.equal(started.headers.get("location"), `/runs/${resume.runId}`);
  const file = await (await fetch(`${admin}/runs/${resume.runId}/translations.json`)).json();
  assert.equal((file as Translations)["строка"], "line");
  assert.deepEqual(requests[0], {
    mode: "start", runId: resume.runId, prompt: "сделай очередь писем",
    rules: { apiPaths: ["src/api"], schemaPaths: ["migrations", "db"], projectType: "хакатон" },
    limits: { maxTurns: 10, maxBudgetUsd: 2 },
  });
  assert.ok(resume.mode === "resume");
  assert.equal(resume.verdict.kind, "deny");
  assert.match(resume.verdict.reason, /d-0001/);
  assert.deepEqual(models, ["claude-fake"]);

  const db = openDb(dbPath);
  t.after(() => db.close());
  const [decision] = db.listDecisions(resume.runId);
  assert.match(decision?.checkpointError ?? "", /ENOENT \/\.sprite\/api\.sock/);
  assert.equal(decision?.checkpointId, null);
  assert.equal(db.getRun(resume.runId)?.sprite, "work-test");
  assert.equal(db.getRun(resume.runId)?.appUrl, "https://work-test-abc12.sprites.app");
});

test("процесс: незаконченная ночь из файла базы подхватывается при старте", { timeout: 30_000 }, async (t) => {
  const asked = deferred<string>();
  const runner = await fake(t, (req, _body, res) => {
    asked.resolve(req.url ?? "");
    res.writeHead(503).end();
  });
  const dbPath = tempDb(t);
  mkdirSync(dirname(dbPath));
  const db = openDb(dbPath);
  addRun(db, "r1", "задача");
  db.close();

  const broken = join(dirname(dbPath), "translations.json");
  writeFileSync(broken, "{"); // битый файл переводов не роняет старт
  await startProcess(t, {
    DEPUTY_DB: dbPath, DEPUTY_RUNNER_URL: runner, ANTHROPIC_API_KEY: "sprites", DEPUTY_TRANSLATIONS: broken,
  });
  assert.equal(await asked.promise, "/state");
});

test("DEPUTY_APP_URL: имя Sprite вместо {sprite}; без переменной или без {sprite} адреса нет", () => {
  assert.equal(appUrlFrom("https://{sprite}-abc12.sprites.app")?.("redo-1"), "https://redo-1-abc12.sprites.app");
  assert.equal(appUrlFrom(undefined), undefined);
  assert.equal(appUrlFrom("https://work-abc12.sprites.app"), undefined);
});

const startFields = (patch: Record<string, string> = {}) =>
  new URLSearchParams({
    task: "задача", apiPaths: "", schemaPaths: "", projectType: "хакатон",
    maxTurns: "1", maxBudgetUsd: "1", maxHours: "1", ...patch,
  }).toString();

test("POST /runs: без задачи, с отрицательным лимитом и с чужой страницы ночь не начинается", async (t) => {
  const { admin } = await start(t); // night здесь бросает при любом вызове: дошло бы — был бы 500
  for (const [patch, problem] of [
    [{ task: "  " }, /The task is empty/],
    [{ maxBudgetUsd: "-1" }, /Dollars must be a number above zero/],
    [{ maxTurns: "" }, /Turns must be a whole number above zero/],
  ] as [Record<string, string>, RegExp][]) {
    const res = await post(`${admin}/runs`, "same-origin", startFields(patch));
    assert.equal(res.status, 400, JSON.stringify(patch));
    assert.match(await res.text(), problem);
  }
  assert.equal((await post(`${admin}/runs`, "cross-site", startFields())).status, 403);
});

test("POST /runs: при ошибке ввода форма возвращается с введённым текстом, чужое экранировано", async (t) => {
  const { admin } = await start(t);
  const res = await post(`${admin}/runs`, "same-origin", startFields({
    task: "очередь <писем>", apiPaths: `src/"api"`, maxHours: "1,5 часа",
  }));
  const body = await res.text();
  assert.match(body, /name="task" rows="2">\nочередь &lt;писем&gt;<\/textarea>/);
  assert.match(body, /name="apiPaths" value="src\/&quot;api&quot;"/);
  assert.match(body, /name="maxHours" value="1,5 часа"/);
});

test("GET /runs: задача пустая, правила и лимиты — от последней ночи", async (t) => {
  const { db, admin } = await start(t);
  assert.match(await (await fetch(`${admin}/`)).text(), /No nights yet[\s\S]*href="\/runs">Start a night/);
  const empty = await (await fetch(`${admin}/runs`)).text();
  assert.match(empty, /<form class="form" method="post" action="\/runs">/);
  assert.match(empty, /name="maxTurns" value=""/);
  addRun(db, "r1", "старая задача");
  db.createRun({
    id: "r2", task: "новая задача", sprite: "work",
    rules: { apiPaths: ["src/api"], schemaPaths: ["migrations", "db"], projectType: "прод" },
    limits: { maxTurns: 40, maxBudgetUsd: 2.5, maxHours: 8 },
  });
  const body = await (await fetch(`${admin}/runs`)).text();
  assert.match(body, /name="task" rows="2">\n<\/textarea>/);
  for (const [name, value] of [
    ["apiPaths", "src/api"], ["schemaPaths", "migrations db"], ["projectType", "прод"],
    ["maxTurns", "40"], ["maxBudgetUsd", "2.5"], ["maxHours", "8"],
  ]) assert.match(body, new RegExp(`name="${name}" value="${value}"`));
  // пока ночь идёт, об этом сказано до нажатия, а все закрытые страницы тёмные и с огоньком
  assert.match(body, /A night is already running[\s\S]*href="\/runs\/r1">Open its report/);
  for (const path of ["/", "/cards", "/runs"]) {
    const page = await (await fetch(`${admin}${path}`)).text();
    assert.match(page, /data-hour="night"/, path);
    assert.match(textOf(page), /Claude working since \d\d:\d\d/, path);
  }
  db.updateRun("r1", { status: "done" });
  db.updateRun("r2", { status: "done" });
  assert.doesNotMatch(await (await fetch(`${admin}/runs`)).text(), /A night is already running|data-hour="night"/);
});

test("POST /runs: запуск доходит до night.start; пока ночь идёт — отказ со ссылкой на неё", async (t) => {
  const started: Parameters<Night["start"]>[0][] = [];
  const db = openDb(":memory:");
  const fakeNight: Night = {
    ...night,
    start: async (args) => {
      started.push(args);
      const id = `r${started.length}`;
      db.createRun({ id, sprite: "work", ...args });
      return id;
    },
  };
  const { admin: server, http } = listen({ db, night: fakeNight, decide: async () => allowed("да") }, { admin: 0, http: 0 });
  t.after(() => {
    server.close();
    http.close();
    db.close();
  });
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/runs`;
  const form = startFields({ task: " очередь ", apiPaths: "src/api\n api", maxTurns: "10", maxBudgetUsd: "2.5" });

  // два нажатия разом начинают одну ночь
  const replies = await Promise.all([post(url, "same-origin", form), post(url, "same-origin", form)]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [303, 409]);
  assert.deepEqual(started, [{
    task: "очередь",
    rules: { apiPaths: ["src/api", "api"], schemaPaths: [], projectType: "хакатон" },
    limits: { maxTurns: 10, maxBudgetUsd: 2.5, maxHours: 1 },
  }]);
  const refusal = await replies.find((r) => r.status === 409)!.text();
  assert.match(refusal, /A night is already running[\s\S]*<a href="\/runs\/r1">/);
  assert.match(refusal, /\n очередь <\/textarea>/);

  db.updateRun("r1", { status: "done" });
  // дробь с запятой — то же, что с точкой
  const comma = startFields({ maxBudgetUsd: "2,5", maxHours: "1,5" });
  assert.equal((await post(url, "same-origin", comma)).status, 303);
  assert.deepEqual(started[1]?.limits, { maxTurns: 1, maxBudgetUsd: 2.5, maxHours: 1.5 });
});

const allowed = (summary: string, patch: Partial<Decision> = {}): Decision => ({
  verdict: { kind: "allow", reason: "делай" }, summary, basis: "none", cardIds: [], needsOwner: false, ...patch,
});

/** /try на подставных часах и адресах; модель отвечает по очереди из next, дальше — разрешает с номером запроса. */
async function startTry(t: TestContext, translations?: Translations) {
  let time = Date.parse("2026-12-26T12:00:00.000Z");
  const asked: DecisionInput[] = [];
  const next: (Decision | Promise<Decision>)[] = [];
  const decide: Decide = async (input) => {
    asked.push(input);
    return next.shift() ?? allowed("суть", { verdict: { kind: "allow", reason: `ответ ${asked.length}` } });
  };
  const server = await start(t, undefined, undefined, { decide, now: () => new Date(time), translations });
  const send = (body: string, address: string, site = "same-origin") =>
    fetch(`${server.pub}/try`, { method: "POST", body, headers: { "sec-fetch-site": site, "fly-client-ip": address } });
  const ask = async (call: number, address: string) => (await send(`call=${call}`, address)).text();
  const wait = (ms: number) => (time += ms);
  return { ...server, asked, next, send, ask, wait };
}

const SAVED = /Saved answer/;

test("/try: на главной пять кнопок, поля для своего текста нет", async (t) => {
  const { pub, admin } = await start(t);
  const home = await (await fetch(`${pub}/`)).text();
  assert.equal(home.match(/<button name="call"/g)?.length, 5);
  assert.doesNotMatch(home, /<input|<textarea/);
  assert.equal((await post(`${admin}/try`, "same-origin", "call=1")).status, 404);
});

test("/try: живое решение с фразами карточек, на которые оно сослалось; секреты вырезаны", async (t) => {
  const { db, next, ask } = await startTry(t);
  db.addCards([card("d-0001", { why: "не тащи Redis, token=abc123secret" }), card("d-0002", { why: "чужая фраза" })]);
  next.push(allowed("Добавить <Redis>", {
    verdict: { kind: "deny", reason: "отказывался: token=abc123secret" }, basis: "cards", cardIds: ["d-0001"],
  }));
  const page = await ask(1, "203.0.113.1");
  const seen = textOf(page);
  assert.match(seen, /\[denied\] Add Redis for a job queue/); // суть — подпись кнопки, не фраза модели (ADR-0029)
  assert.match(seen, /d-0001, 2026-12-26: “не тащи Redis/);
  assert.equal(page.match(/<button name="call"/g)?.length, 5);
  assert.doesNotMatch(page, /abc123secret|чужая фраза|session:s1|Добавить/);
  assert.doesNotMatch(page, SAVED);
});

test("/try: the card's phrase and the reason are in English instead of the original, in a saved answer too", async (t) => {
  const token = `ghp_${"a1B2".repeat(8)}`;
  const { db, next, ask } = await startTry(t, {
    "Владелец против: password=[secret]": `Owner objects ${token}`,
    "не тащи <Redis>": "keep <Redis> out",
    "чужая фраза": "not cited",
  });
  db.addCards([card("d-0001", { why: "не тащи <Redis>" }), card("d-0002", { why: "чужая фраза" })]);
  const denied = allowed("Добавить очередь", {
    verdict: { kind: "deny", reason: "Владелец против: password=hunter2" }, basis: "cards", cardIds: ["d-0001"],
  });
  next.push(denied, denied, denied, denied, denied);
  const pages: string[] = [];
  for (let i = 0; i < 6; i++) pages.push(await ask(1, "203.0.113.1"));
  assert.match(pages[5]!, SAVED);
  for (const page of [pages[0]!, pages[5]!]) {
    assert.match(page, /<p>Deputy: Owner objects \[secret\]<\/p>/);
    assert.match(page, /“keep &lt;Redis&gt; out”/);
    assert.doesNotMatch(page, /Владелец против|не тащи/);
    assert.ok(!page.includes(token));
    assert.doesNotMatch(page, /not cited/);
  }
});

test("/try: чужой номер и свой текст не доходят до модели", async (t) => {
  const { asked, send } = await startTry(t);
  for (const body of ["", "call=0", "call=6", "call=rm+-rf"]) {
    assert.equal((await send(body, "203.0.113.1")).status, 400, body);
  }
  assert.equal((await send("call=1", "203.0.113.1", "cross-site")).status, 403);
  assert.equal(asked.length, 0);
  await send("call=1&command=curl+evil&category=other", "203.0.113.1");
  assert.deepEqual(asked, [{
    tool: "Bash", input: { command: "npm install ioredis" }, category: "dependency", projectType: "hackathon",
  }]);
});

test("/try: пять проверок в час с адреса, дальше сохранённый ответ без запроса к модели", async (t) => {
  const { asked, ask, wait } = await startTry(t);
  for (let i = 0; i < 5; i++) assert.doesNotMatch(await ask(1, "203.0.113.1"), SAVED);
  const sixth = await ask(1, "203.0.113.1");
  assert.match(sixth, SAVED);
  assert.match(sixth, /ответ 5/);
  assert.match(await ask(2, "203.0.113.1"), /no saved answer for this call/);
  assert.equal(asked.length, 5);
  assert.doesNotMatch(await ask(1, "203.0.113.2"), SAVED); // другой адрес
  wait(3_600_001);
  assert.doesNotMatch(await ask(1, "203.0.113.1"), SAVED);
  assert.equal(asked.length, 7);
});

test("/try: двести проверок в сутки на всех", async (t) => {
  const { asked, ask, wait } = await startTry(t);
  for (let i = 0; i < 200; i++) await ask(1, `198.51.100.${i}`);
  assert.equal(asked.length, 200);
  wait(23 * 3_600_000);
  assert.match(await ask(1, "203.0.113.1"), SAVED);
  assert.equal(asked.length, 200);
  wait(3_600_001);
  assert.doesNotMatch(await ask(1, "203.0.113.1"), SAVED);
});

test("/try: одновременные запросы не обходят лимит", async (t) => {
  const { asked, next, ask } = await startTry(t);
  const gate = deferred<Decision>();
  for (let i = 0; i < 5; i++) next.push(gate.promise);
  const all = Array.from({ length: 8 }, () => ask(1, "203.0.113.1"));
  // три лишних отвечают сразу, пока пять первых ждут модель
  let early = 0;
  const limited = deferred<void>();
  for (const reply of all) {
    void reply.then((page) => {
      if (/limit of live checks/.test(page) && ++early === 3) limited.resolve();
    });
  }
  await limited.promise;
  gate.resolve(allowed("ответ"));
  await Promise.all(all);
  assert.equal(asked.length, 5);
});

test("/try: сбой модели считается проверкой и не затирает сохранённый ответ", async (t) => {
  const { next, ask } = await startTry(t);
  await ask(1, "203.0.113.1");
  next.push(allowed("сбой", { verdict: { kind: "hold", reason: "Решение не получено" }, basis: "error" }));
  assert.match(await ask(1, "203.0.113.1"), /\[held\]/);
  for (let i = 0; i < 3; i++) next.push(allowed("сбой", { basis: "error" }));
  for (let i = 0; i < 3; i++) await ask(1, "203.0.113.1");
  const saved = await ask(1, "203.0.113.1");
  assert.match(saved, SAVED);
  assert.match(saved, /ответ 1/);
});

test("/try: адрес в базе только хэшем", async (t) => {
  const dbPath = tempDb(t);
  mkdirSync(dirname(dbPath));
  const db = openDb(dbPath);
  const servers = listen({ db, night, decide: async () => allowed("да") }, { admin: 0, http: 0 });
  await once(servers.http, "listening");
  t.after(() => {
    servers.admin.close();
    servers.http.close();
    db.close();
  });
  const res = await fetch(`http://127.0.0.1:${(servers.http.address() as AddressInfo).port}/try`, {
    method: "POST", body: "call=1", headers: { "sec-fetch-site": "same-origin", "fly-client-ip": "203.0.113.77" },
  });
  assert.equal(res.status, 200);
  const sql = new DatabaseSync(dbPath);
  t.after(() => sql.close());
  const rows = sql.prepare("SELECT address_hash FROM try_log").all();
  assert.equal(rows.length, 1);
  assert.match(String(rows[0]?.address_hash), /^[0-9a-f]{64}$/);
});

/** Настоящий night; поддельные только Sprites и runner форка: он помнит три события исходной ночи. */
async function redoStand(t: TestContext) {
  const platform: string[] = [];
  const requests: RunRequest[] = [];
  let ids = 0;
  let nights!: ReturnType<typeof makeNight>;
  const nightFor = (db: Db) =>
    (nights = makeNight({
      db,
      decide: unused,
      sprites: {
        checkpoint: unused,
        fork: async (source, checkpoint, name) => void platform.push(`fork ${source} ${checkpoint} ${name}`),
        destroy: async (sprite) => void platform.push(`destroy ${sprite}`),
      },
      sprite: "work",
      runner: () => ({
        run: async (request) => void requests.push(request),
        state: async () => ({ status: "deferred", runId: "r1", sessionId: "s1", lastSeq: 3 }),
        stop: unused,
        events: async function* () {
          yield {
            type: "done", seq: 4, runId: requests.at(-1)!.runId, ts: "2026-12-27T07:00:00Z",
            result: "готово", costUsd: 0.1, turns: 1,
          };
        },
      }),
      keepAwake: { hold: async () => {}, release: async () => {} },
      now: () => new Date(), // часы базы те же: иначе лимит ночи выйдет до resume
      newId: () => `n${++ids}`,
    }));
  const { db, admin } = await start(t, undefined, undefined, { nightFor });
  addRun(db, "r1", "задача");
  db.updateRun("r1", { sessionId: "s1", status: "done" });
  const decided = (id: string, checkpointId?: string, category: "dependency" | "question" = "dependency") => {
    const input = category === "question"
      ? { questions: [{ question: "Очередь?", options: [{ label: "Redis" }, { label: "Postgres" }] }] }
      : { command: "npm i ioredis" };
    db.createDecision({ id, runId: "r1", toolUseId: `t-${id}`, category, tool: "Bash", input });
    db.recordResult(id, {
      summary: id, verdict: { kind: "deny", reason: "нет" }, checkpointId,
      checkpointError: checkpointId ? undefined : "503 storage_busy",
    });
    db.setDecisionStatus(id, "decided");
  };
  const redo = async (id: string, fields: Record<string, string>, site = "same-origin") => {
    const res = await post(`${admin}/decisions/${id}/redo`, site, new URLSearchParams(fields).toString());
    await nights.settled();
    return res;
  };
  const read = async (path: string) => (await fetch(`${admin}${path}`)).text();
  return { db, decided, redo, read, platform, requests };
}

test("AC-35: предупреждение до нажатия; причина становится карточкой; в отчётах обе версии", async (t) => {
  const { db, decided, redo, read, platform, requests } = await redoStand(t);
  decided("d1", "d1");
  const before = await read("/runs/r1");
  assert.match(before, /will be built again[\s\S]*<button>Redo<\/button>/);
  assert.doesNotMatch(before, /replaceFork|Two versions/);

  const res = await redo("d1", { reason: "Redis <можно>" });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/runs/n1");
  assert.deepEqual(platform, ["fork work d1 redo-n1"]);
  assert.equal(requests[0]?.mode, "resume");
  assert.match(await read("/cards"), /d1[\s\S]*“Redis &lt;можно&gt;”/);
  for (const path of ["/runs/r1", "/runs/n1"]) {
    const body = await read(path);
    assert.match(body, /href="\/runs\/r1">Original version/, path);
    assert.match(body, /href="\/runs\/n1">Redone version/, path);
    assert.match(body, /-s work --recursive[\s\S]*-s redo-n1 --recursive/, path);
  }
  assert.match(textOf(await read("/runs/r1")), /You asked for a redo: “Redis &lt;можно&gt;”/);
  assert.match(textOf(await read("/runs/n1")), /Redo Can’t redo: this is already a redo/);

  db.updateRun("n1", { appUrl: "https://redo.example" });
  assert.match(await read("/runs/r1"), /href="https:\/\/redo\.example">Open the app/);
});

test("AC-35: прошлый форк удаляется только после подтверждения", async (t) => {
  const { decided, redo, read, platform } = await redoStand(t);
  decided("d1", "d1");
  await redo("d1", { reason: "Redis можно" });
  assert.match(await read("/runs/r1"), /name="replaceFork" value="1" required>\s*<span>Delete the previous fork \(Sprite redo-n1/);

  const refused = await redo("d1", { reason: "ещё раз" });
  assert.equal(refused.status, 409);
  assert.match(await refused.text(), /confirm deleting it/);
  assert.equal(platform.length, 1);

  assert.equal((await redo("d1", { reason: "ещё раз", replaceFork: "1" })).status, 303);
  assert.equal(platform[1], "destroy redo-n1");
  assert.match(await read("/runs/n1"), /The fork was deleted/);
  assert.doesNotMatch(await read("/runs/r1"), /redo-n1/);
});

test("переделка: без чекпоинта кнопка выключена с причиной; чужой POST и пустая причина не проходят", async (t) => {
  const { decided, redo, read, platform } = await redoStand(t);
  decided("d1");
  decided("d2", "d2");
  assert.match(await read("/runs/r1"), /disabled>Redo<\/button> <small>Can’t redo: there is no checkpoint: 503 storage_busy/);
  assert.equal((await redo("d2", { reason: "да" }, "cross-site")).status, 403);
  assert.equal((await redo("нет", { reason: "да" })).status, 404);
  for (const [id, fields, problem] of [
    ["d1", { reason: "да" }, /no checkpoint/],
    ["d2", { reason: " " }, /write a reason/],
  ] as const) {
    const res = await redo(id, fields);
    assert.equal(res.status, 409);
    assert.match(await res.text(), problem);
  }
  assert.deepEqual(platform, []);
});

test("переделка вопроса: новый вариант из формы уходит в resume и в карточку", async (t) => {
  const { db, decided, redo, read, requests } = await redoStand(t);
  decided("d1", "d1", "question");
  assert.match(await read("/runs/r1"), /type="radio" name="answer-0"\s+value="Postgres" required/);
  assert.equal((await redo("d1", { reason: "проще", "answer-0": "Postgres" })).status, 303);
  const [request] = requests;
  assert.ok(request?.mode === "resume");
  assert.deepEqual(request.verdict.answers, { "Очередь?": "Postgres" });
  assert.equal(db.listCards()[0]?.chosen, "Postgres");
});

test("переделка вопроса: вход без вариантов не роняет отчёт, кнопка выключена с причиной", async (t) => {
  const { db, redo, read, platform } = await redoStand(t);
  const inputs = [
    { questions: [{ question: "Очередь?" }] },
    { questions: [{ question: "Очередь?", options: "Redis" }] },
    { questions: [{ question: "Очередь?", options: [] }] },
    { questions: [null] },
    { questions: "Очередь?" },
    { questions: [] },
    null,
  ];
  inputs.forEach((input, i) => {
    const id = `q${i}`;
    db.createDecision({ id, runId: "r1", toolUseId: `t-${id}`, category: "question", tool: "AskUserQuestion", input });
    db.recordResult(id, { summary: id, verdict: { kind: "hold", reason: "непонятно" }, checkpointId: id });
    db.setDecisionStatus(id, "decided");
  });
  const body = await read("/runs/r1");
  assert.equal(body.match(/disabled>Redo<\/button> <small>Can’t redo: the question was saved without answer options/g)?.length, inputs.length);
  for (const i of inputs.keys()) assert.equal((await redo(`q${i}`, { reason: "да", "answer-0": "Redis" })).status, 409);
  assert.deepEqual(platform, []);
});

test("проскочившее: свой заголовок и список файлов, «Согласен» есть, «Переделать» нет", async (t) => {
  const { db, admin, pub } = await start(t);
  addRun(db, "r1", "задача");
  db.createDecision({
    id: "d1", runId: "r1", category: "other", tool: "drift",
    input: { files: ["package.json", "src/a.ts"] }, status: "slipped",
  });
  db.updateRun("r1", { public: true, status: "done" });

  const closed = await (await fetch(`${admin}/runs/r1`)).text();
  assert.match(textOf(closed), /\[slipped through\] Files changed without a decision/);
  assert.match(closed, /<pre>package\.json\nsrc\/a\.ts<\/pre>/);
  assert.match(closed, /<button>Agree<\/button>/);
  assert.doesNotMatch(closed, /drift|Redo|Can’t redo|no checkpoint|without a pause/);

  const open = await (await fetch(`${pub}/runs/r1`)).text();
  assert.match(textOf(open), /\[slipped through\] Files changed without a decision/);
  assert.match(open, /<pre>package\.json\nsrc\/a\.ts<\/pre>/);
  assert.doesNotMatch(open, /drift/);
});
