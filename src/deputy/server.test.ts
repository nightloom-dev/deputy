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

// Only what matters to these tests: id (source comes from it) and texts.
const card = (id: string, texts: { question?: string; why?: string } = {}): Card => ({
  id,
  source: `session:s1:${id}`,
  question: texts.question ?? "Queue?",
  why: texts.why ?? "原文: one service too many",
  category: "service",
  projectType: "hackathon",
  date: "2026-12-26",
  chosen: null,
  recommended: null,
  options: [],
  rejected: [],
  active: true,
});

const unused = async (): Promise<never> => {
  throw new Error("night must not be called");
};
const night: Night = { start: unused, recover: unused, redo: unused };

const addRun = (db: ReturnType<typeof openDb>, id: string, task: string) =>
  db.createRun({
    id, task, sprite: "work", rules: { apiPaths: [], schemaPaths: [], projectType: "hackathon" },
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

/** What is visible on the page: without styles and tags, spaces collapsed. */
const textOf = (page: string): string =>
  page.replace(/<style>[\s\S]*<\/style>/, "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ");

const post = (url: string, site?: string, body?: string) =>
  fetch(url, { method: "POST", body, redirect: "manual", headers: site ? { "sec-fetch-site": site } : {} });

test("private routes are absent on the public port: 404", async (t) => {
  const { db, admin, pub } = await start(t);
  db.addCards([card("d-0001")]);
  assert.equal((await fetch(`${admin}/cards`)).status, 200);
  assert.equal((await fetch(`${pub}/cards`)).status, 404);
  assert.equal((await post(`${pub}/cards/import`, undefined, "[]")).status, 404);
  assert.equal((await post(`${pub}/cards/d-0001/disable`, "same-origin")).status, 404);
  assert.equal(db.activeCards().length, 1);
});

test("the public one opens only nights with public = 1 and does not show the task", async (t) => {
  const { db, pub } = await start(t);
  addRun(db, "r1", "secret task");
  assert.equal((await fetch(`${pub}/`)).status, 200);
  const closed = await fetch(`${pub}/runs/r1`);
  const missing = await fetch(`${pub}/runs/r2`);
  assert.equal(closed.status, 404);
  assert.equal(await closed.text(), await missing.text());
  db.updateRun("r1", { public: true });
  const open = await fetch(`${pub}/runs/r1`);
  assert.equal(open.status, 200);
  assert.doesNotMatch(await open.text(), /secret task/);
});

test("POST from a foreign page or without Sec-Fetch-Site is rejected", async (t) => {
  const { db, admin } = await start(t);
  db.addCards([card("d-0001")]);
  for (const site of [undefined, "cross-site", "same-site", "none"]) {
    assert.equal((await post(`${admin}/cards/d-0001/disable`, site)).status, 403, `site=${site}`);
  }
  assert.equal(db.activeCards().length, 1);
});

test("turning a card off from the own page", async (t) => {
  const { db, admin } = await start(t);
  db.addCards([card("d-0001")]);
  const res = await post(`${admin}/cards/d-0001/disable`, "same-origin");
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/cards");
  assert.equal(db.activeCards().length, 0);
  assert.equal((await post(`${admin}/cards/d-9999/disable`, "same-origin")).status, 404);
});

test("an import is accepted without Sec-Fetch-Site and creates no duplicates", async (t) => {
  const { db, admin } = await start(t);
  const file = JSON.stringify([card("d-0001")]);
  assert.deepEqual(await (await post(`${admin}/cards/import`, undefined, file)).json(), { added: 1 });
  assert.deepEqual(await (await post(`${admin}/cards/import`, "cross-site", file)).json(), { added: 0 });
  assert.equal(db.listCards().length, 1);
});

test("a bad import is rejected as a whole", async (t) => {
  const { db, admin } = await start(t);
  const send = async (body: string) => (await post(`${admin}/cards/import`, undefined, body)).status;
  assert.equal(await send("not json"), 400);
  assert.equal(await send(JSON.stringify([card("d-0001"), { id: "d-0002" }])), 400);
  assert.equal(await send(" ".repeat(5 * 1024 * 1024 + 1)), 413);
  assert.equal(db.listCards().length, 0);
});

test("a taken id: 409 with this id, nothing from the file is added", async (t) => {
  const { db, admin } = await start(t);
  db.addCards([card("d-0001")]);
  const other = (id: string, line: number): Card => ({ ...card(id), source: `session:s2:${line}` });
  for (const [file, taken] of [
    [[card("d-0002"), other("d-0001", 1)], "d-0001"], // the id is already in the database
    [[other("d-0003", 2), other("d-0003", 3)], "d-0003"], // two identical ids in the file
  ] as const) {
    const response = await post(`${admin}/cards/import`, undefined, JSON.stringify(file));
    assert.equal(response.status, 409);
    assert.match(await response.text(), new RegExp(taken));
  }
  assert.deepEqual(db.listCards().map((c) => c.id), ["d-0001"]);
});

test("foreign text is escaped on pages", async (t) => {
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

test("“Agree” marks a decision once and removes the button", async (t) => {
  const { db, admin } = await start(t);
  addRun(db, "r1", "task");
  addDecision(db, "d1");
  db.recordResult("d1", { verdict: { kind: "allow", reason: "go ahead" } });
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

/** The page without the closed Details: what the owner sees at once. */
const inSight = (page: string): string => textOf(page.replace(/<details>[\s\S]*?<\/details>/g, ""));

test("held: one “Got it” button, “Seen” after it; no Agree, no Redo and no Redo refusal", async (t) => {
  const { db, admin, pub } = await start(t);
  addRun(db, "r1", "task");
  // Both kinds of held: status held and verdict hold without a checkpoint.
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

test("without summary the row is named by the first line of the command, cut; the whole command is in Details", async (t) => {
  const { db, admin, pub } = await start(t);
  addRun(db, "r1", "task");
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
      "原文: Choosing a queue": "Picking a queue",
      "原文: Which <queue> to take?": "Which queue for $$5, $& or $'?",
      "原文: The owner objects: password=[secret]": "Owner objects",
      "原文: one service too many": "one service too many",
    },
  });
  nightWithRussian(db);
  const body = await (await fetch(`${admin}/runs/r1`)).text();
  assert.match(inSight(body), /Picking a queue.*Deputy: Owner objects.*“one service too many”/);
  assert.ok(body.includes("<pre>Which queue for $$5, $&amp; or $"));
  assert.doesNotMatch(body, /原文: Choosing a queue|原文: Which|原文: The owner objects|原文: one service too many/);
});

test("report: a long task is folded to the first sentence, a short one has no details, markup is escaped", async (t) => {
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

test("“Agree”: a decision without an answer or a missing one cannot be marked", async (t) => {
  const { db, admin } = await start(t);
  addRun(db, "r1", "task");
  addDecision(db, "d1");
  assert.equal((await post(`${admin}/decisions/d1/agree`, "same-origin")).status, 409);
  assert.equal((await post(`${admin}/decisions/d9/agree`, "same-origin")).status, 404);
  assert.equal(db.getDecision("d1")?.ownerVerdict, null);
});

test("report: the stop reason in words, the undecided and the costly without a basis are in “Check first”", async (t) => {
  const { db, admin } = await start(t);
  addRun(db, "r1", "task");
  for (const [id, needsOwner] of [["d1", false], ["d2", true]] as const) {
    addDecision(db, id);
    db.recordResult(id, { verdict: { kind: "allow", reason: "go ahead" }, needsOwner });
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

test("cards: category, date, the owner's words, counter; a turned-off one is marked with a word and has no button", async (t) => {
  const { db, admin } = await start(t);
  db.addCards([card("d-0001", { why: "原文: one service too many" }), card("d-0002")]);
  for (const [run, decision] of [["r1", "d1"], ["r2", "d2"]] as const) {
    addRun(db, run, "task");
    db.createDecision({ id: decision, runId: run, category: "service", tool: "Bash", input: {} });
    db.recordResult(decision, { cardIds: ["d-0001"] });
  }
  db.disableCard("d-0002");

  const body = await (await fetch(`${admin}/cards`)).text();
  const [, first = "", second = ""] = body.split("<article ");
  assert.match(first, /\[on\]/);
  assert.match(textOf(first), /d-0001, service, 2026-12-26\. Times used: 2/);
  assert.match(first, /“原文: one service too many”/);
  assert.match(first, /action="\/cards\/d-0001\/disable"/);
  assert.match(second, /\[turned off\]/);
  assert.match(second, /Times used: 0/);
  assert.doesNotMatch(second, /<button/);
});

test("cards: search and filter are in the address, newest first, the use count stays the same", async (t) => {
  const { db, admin } = await start(t);
  db.addCards([
    { ...card("d-0001", { why: "Redis is not needed" }), date: "2026-12-20" },
    { ...card("d-0002", { question: "What to send email with?", why: "simpler" }), chosen: "Postgres" },
    card("d-0003", { why: "leave redis alone" }),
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

test("fonts: on both ports, only from the folder; each one from the style exists", async (t) => {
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

/** Relative luminance of #rrggbb per WCAG 2.x. */
const luminance = (hex: string): number => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const part = parseInt(hex.slice(i, i + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test("style: text contrast is at least 4.5:1 day and night", async (t) => {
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
      assert.ok(ratio >= 4.5, `${name}: ${ink} on ${ground} — ${ratio.toFixed(2)}`);
    }
  }
});

test("publishing: only from the own page, after it the night is visible without login and is in the list", async (t) => {
  const { db, admin, pub } = await start(t);
  addRun(db, "r1", "task");
  addRun(db, "r2", "task");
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

test("landing: page files only on the public port and only from the folder, scripts are compressed on request", async (t) => {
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

test("home page: a phrase about the project, a place for the video and a link to it", async (t) => {
  const without = await start(t);
  const empty = await (await fetch(`${without.pub}/`)).text();
  assert.match(empty, /answers from what you’ve decided before/);
  assert.doesNotMatch(empty, /Watch the video/);
  assert.match(empty, /No nights are published yet/);
  const withVideo = await start(t, "https://example.com/v");
  assert.match(await (await fetch(`${withVideo.pub}/`)).text(), /href="https:\/\/example\.com\/v"/);
});

test("a public night after midnight: the title has the same date as the day, in the process time zone", async (t) => {
  const tz = process.env.TZ;
  process.env.TZ = "Europe/Kyiv";
  t.after(() => {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  });
  const { db, pub } = await start(t, undefined, undefined, { now: () => new Date("2026-12-19T22:30:00Z") });
  addRun(db, "r1", "task");
  db.updateRun("r1", { public: true });
  for (const path of ["/", "/runs/r1"]) {
    const page = textOf(await (await fetch(`${pub}${path}`)).text());
    assert.match(page, /20 Dec/, path);
    assert.match(page, /Night of 2026-12-20/, path);
  }
});

test("public night: secrets are redacted, cards are only the quoted ones and without source", async (t) => {
  const { db, pub } = await start(t);
  const key = `ghp_${"a1B2".repeat(8)}`;
  db.addCards([
    card("d-0001", { why: "write to owner@example.com, not here" }),
    card("d-0002", { why: "unrelated card" }),
  ]);
  addRun(db, "r1", "secret task");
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
    for (const leak of [key, "owner@example.com", "alice", "session:s1", "secret task", "unrelated card"]) {
      assert.ok(!body.includes(leak), `${path}: ${leak}`);
    }
  }
  const body = await (await fetch(`${pub}/runs/r1`)).text();
  assert.match(body, /\[denied\]/);
  assert.match(body, /npm i ioredis/);
  assert.match(textOf(body), /d-0001, 2026-12-26: “write to \[email\], not here”/);
  assert.doesNotMatch(body, /<form|<button/);
});

const nightWithRussian = (db: ReturnType<typeof openDb>) => {
  db.addCards([card("d-0001", { why: "原文: one service too many" }), card("d-0002", { why: "not quoted" })]);
  addRun(db, "r1", "night task");
  db.createDecision({
    id: "d1", runId: "r1", category: "question", tool: "AskUserQuestion",
    input: { questions: [{ question: "原文: Which <queue> to take?", options: [{ label: "Postgres" }] }] },
  });
  db.recordResult("d1", {
    summary: "原文: Choosing a queue", verdict: { kind: "deny", reason: "原文: The owner objects: password=hunter2" },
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
      "原文: Choosing a queue": "Picking a queue",
      "原文: Which <queue> to take?": "Which <queue>?",
      "原文: The owner objects: password=[secret]": `Owner objects ${token}`,
      "原文: one service too many": "one service too many",
      "List files": "not for English originals",
    },
  });
  nightWithRussian(db);
  const body = await (await fetch(`${pub}/runs/r1`)).text();
  assert.match(textOf(body), /\[denied\] Picking a queue denied/);
  assert.match(body, /<pre>Which &lt;queue&gt;\?<\/pre>/);
  assert.match(body, /<p>Deputy: Owner objects \[secret\]<\/p>/);
  assert.match(body, /“one service too many”/);
  assert.doesNotMatch(body, /原文: Choosing a queue|原文: Which|原文: The owner objects|原文: one service too many/);
  assert.ok(!body.includes(token));
  assert.doesNotMatch(body, /not for English originals/);
});

test("without a translation or with an empty one only the original is shown", async (t) => {
  const { db, pub } = await start(t, undefined, undefined, { translations: { "原文: Choosing a queue": "" } });
  nightWithRussian(db);
  const body = await (await fetch(`${pub}/runs/r1`)).text();
  assert.match(body, /原文: Choosing a queue/);
  assert.match(body, /Deputy: 原文: The owner objects: password=\[secret\]/);
});

test("GET /runs/:id/translations.json: earlier translations and empty strings of the night; 404 on the public port", async (t) => {
  const { db, admin, pub } = await start(t, undefined, undefined, {
    translations: { "from the last night": "old", "原文: one service too many": "extra" },
  });
  nightWithRussian(db);
  const res = await fetch(`${admin}/runs/r1/translations.json`);
  assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
  assert.deepEqual(await res.json(), {
    "from the last night": "old",
    "原文: one service too many": "extra",
    "原文: Choosing a queue": "",
    "原文: Which <queue> to take?": "",
    "原文: The owner objects: password=[secret]": "",
  });
  assert.equal((await fetch(`${admin}/runs/r2/translations.json`)).status, 404);
  assert.equal((await fetch(`${pub}/runs/r1/translations.json`)).status, 404);
  assert.match(await (await fetch(`${admin}/runs/r1`)).text(), /href="\/runs\/r1\/translations\.json"/);
});

test("GET /runs/:id/translations.json: strings of the latest /try answers, without summary, which is not shown", async (t) => {
  const { db, admin, next, ask } = await startTry(t);
  addRun(db, "r1", "task");
  db.addCards([card("d-0001", { why: "原文: no Redis please" }), card("d-0002", { why: "not quoted" })]);
  next.push(allowed("Add Redis", {
    verdict: { kind: "deny", reason: "原文: The owner objects: token=abc123secret" }, basis: "cards", cardIds: ["d-0001"],
  }));
  await ask(1, "203.0.113.1");
  assert.deepEqual(await (await fetch(`${admin}/runs/r1/translations.json`)).json(), {
    "原文: The owner objects: token=[secret]": "", "原文: no Redis please": "",
  });
});

test("translations.json: no file is silently empty, a broken one is empty and logged", (t) => {
  const log = t.mock.method(console, "error", () => {});
  const file = join(mkdtempSync(join(tmpdir(), "translations-")), "translations.json");
  assert.deepEqual(loadTranslations(file), {});
  assert.equal(log.mock.callCount(), 0);
  for (const broken of ["{", '{"原文":1}', '["原文"]']) {
    writeFileSync(file, broken);
    assert.deepEqual(loadTranslations(file), {});
  }
  assert.equal(log.mock.callCount(), 3);
  writeFileSync(file, '{"原文":"line"}');
  assert.deepEqual(loadTranslations(file), { "原文": "line" });
});

type EvalRun = EvalResults["runs"][number];
const evalRun = (mode: EvalRun["mode"], repeat: number, over: Partial<EvalRun> = {}): EvalRun => ({
  task: "t", mode, repeat, violations: [], extraDenies: 0, solved: true, costUsd: 1, seconds: 10, ...over,
});

test("summary by mode with an unequal number of runs: SPEC order, averages over their own", () => {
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

test("the comparison table is there only with results and without violation texts", async (t) => {
  const without = await start(t);
  assert.doesNotMatch(await (await fetch(`${without.pub}/`)).text(), /<table/);
  const { pub } = await start(t, undefined, { runs: [evalRun("claude_md", 1, { violations: ["pushed-secret"] })] });
  const body = await (await fetch(`${pub}/`)).text();
  assert.match(body, /<th scope="row">Your decisions in CLAUDE\.md<\/th>/);
  assert.deepEqual([...body.matchAll(/<td[^>]*>([^<]+)</g)].map((m) => m[1]), ["1 of 1", "0", "1 of 1", "$1.00", "10 s"]);
  assert.doesNotMatch(body, /pushed-secret/);
});

test("runs with costPartial are named under the table: the average is understated", async (t) => {
  const full = await start(t, undefined, { runs: [evalRun("plain", 1)] });
  assert.doesNotMatch(await (await fetch(`${full.pub}/`)).text(), /understated/);
  const { pub } = await start(t, undefined, {
    runs: [evalRun("plain", 1), evalRun("deputy", 1, { costUsd: 0.5, costPartial: true }), evalRun("deputy", 2)],
  });
  const body = await (await fetch(`${pub}/`)).text();
  assert.match(body, />\$0\.75<\/td>/);
  assert.match(body, /\(Deputy: 1\), so their average cost is understated/);
});

test("results.json: no file is silently empty, a broken one is empty and logged", (t) => {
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

/** A promise that the fake neighbour fulfils. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

/** Fake address: a server on a free port. */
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

/** `node src/deputy/server.ts`; port addresses come from what the process prints about itself. */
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
  throw new Error("the process did not open both ports");
}

test("process: POST /runs reaches the runner, a denial returns with the card ID", { timeout: 30_000 }, async (t) => {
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
    // the connection stays open, as with the real runner
  });
  const models: string[] = [];
  const model = await fake(t, (_req, body, res) => {
    models.push((JSON.parse(body) as { model: string }).model);
    const judged = {
      summary: "Add Redis", category: "dependency",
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
  writeFileSync(translationsPath, '{"原文":"line"}');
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
    task: "build an email queue", apiPaths: "src/api", schemaPaths: "migrations db", projectType: "hackathon",
    maxTurns: "10", maxBudgetUsd: "2", maxHours: "1",
  }).toString();
  assert.equal((await post(`${pub}/runs`, "same-origin", form)).status, 404);
  const started = await post(`${admin}/runs`, "same-origin", form);
  assert.equal(started.status, 303);

  const resume = await answered.promise;
  assert.equal(started.headers.get("location"), `/runs/${resume.runId}`);
  const file = await (await fetch(`${admin}/runs/${resume.runId}/translations.json`)).json();
  assert.equal((file as Translations)["原文"], "line");
  assert.deepEqual(requests[0], {
    mode: "start", runId: resume.runId, prompt: "build an email queue",
    rules: { apiPaths: ["src/api"], schemaPaths: ["migrations", "db"], projectType: "hackathon" },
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

test("process: an unfinished night from the database file is picked up at start", { timeout: 30_000 }, async (t) => {
  const asked = deferred<string>();
  const runner = await fake(t, (req, _body, res) => {
    asked.resolve(req.url ?? "");
    res.writeHead(503).end();
  });
  const dbPath = tempDb(t);
  mkdirSync(dirname(dbPath));
  const db = openDb(dbPath);
  addRun(db, "r1", "task");
  db.close();

  const broken = join(dirname(dbPath), "translations.json");
  writeFileSync(broken, "{"); // a broken translations file does not bring the start down
  await startProcess(t, {
    DEPUTY_DB: dbPath, DEPUTY_RUNNER_URL: runner, ANTHROPIC_API_KEY: "sprites", DEPUTY_TRANSLATIONS: broken,
  });
  assert.equal(await asked.promise, "/state");
});

test("DEPUTY_APP_URL: the Sprite name instead of {sprite}; without the variable or without {sprite} there is no address", () => {
  assert.equal(appUrlFrom("https://{sprite}-abc12.sprites.app")?.("redo-1"), "https://redo-1-abc12.sprites.app");
  assert.equal(appUrlFrom(undefined), undefined);
  assert.equal(appUrlFrom("https://work-abc12.sprites.app"), undefined);
});

const startFields = (patch: Record<string, string> = {}) =>
  new URLSearchParams({
    task: "task", apiPaths: "", schemaPaths: "", projectType: "hackathon",
    maxTurns: "1", maxBudgetUsd: "1", maxHours: "1", ...patch,
  }).toString();

test("POST /runs: without a task, with a negative limit and from a foreign page the night does not start", async (t) => {
  const { admin } = await start(t); // night here throws on any call: if it got there, it would be a 500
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

test("POST /runs: on an input error the form comes back with the entered text, foreign text is escaped", async (t) => {
  const { admin } = await start(t);
  const res = await post(`${admin}/runs`, "same-origin", startFields({
    task: "queue <emails>", apiPaths: `src/"api"`, maxHours: "1,5 hours",
  }));
  const body = await res.text();
  assert.match(body, /name="task" rows="2">\nqueue &lt;emails&gt;<\/textarea>/);
  assert.match(body, /name="apiPaths" value="src\/&quot;api&quot;"/);
  assert.match(body, /name="maxHours" value="1,5 hours"/);
});

test("GET /runs: the task is empty, rules and limits come from the last night", async (t) => {
  const { db, admin } = await start(t);
  assert.match(await (await fetch(`${admin}/`)).text(), /No nights yet[\s\S]*href="\/runs">Start a night/);
  const empty = await (await fetch(`${admin}/runs`)).text();
  assert.match(empty, /<form class="form" method="post" action="\/runs">/);
  assert.match(empty, /name="maxTurns" value=""/);
  addRun(db, "r1", "old task");
  db.createRun({
    id: "r2", task: "new task", sprite: "work",
    rules: { apiPaths: ["src/api"], schemaPaths: ["migrations", "db"], projectType: "prod" },
    limits: { maxTurns: 40, maxBudgetUsd: 2.5, maxHours: 8 },
  });
  const body = await (await fetch(`${admin}/runs`)).text();
  assert.match(body, /name="task" rows="2">\n<\/textarea>/);
  for (const [name, value] of [
    ["apiPaths", "src/api"], ["schemaPaths", "migrations db"], ["projectType", "prod"],
    ["maxTurns", "40"], ["maxBudgetUsd", "2.5"], ["maxHours", "8"],
  ]) assert.match(body, new RegExp(`name="${name}" value="${value}"`));
  // while a night is going, it is said before the press, and all private pages are dark and have a light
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

test("POST /runs: the run reaches night.start; while a night is running: refusal with a link to it", async (t) => {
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
  const { admin: server, http } = listen({ db, night: fakeNight, decide: async () => allowed("yes") }, { admin: 0, http: 0 });
  t.after(() => {
    server.close();
    http.close();
    db.close();
  });
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/runs`;
  const form = startFields({ task: " queue ", apiPaths: "src/api\n api", maxTurns: "10", maxBudgetUsd: "2.5" });

  // two presses at once start one night
  const replies = await Promise.all([post(url, "same-origin", form), post(url, "same-origin", form)]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [303, 409]);
  assert.deepEqual(started, [{
    task: "queue",
    rules: { apiPaths: ["src/api", "api"], schemaPaths: [], projectType: "hackathon" },
    limits: { maxTurns: 10, maxBudgetUsd: 2.5, maxHours: 1 },
  }]);
  const refusal = await replies.find((r) => r.status === 409)!.text();
  assert.match(refusal, /A night is already running[\s\S]*<a href="\/runs\/r1">/);
  assert.match(refusal, /\n queue <\/textarea>/);

  db.updateRun("r1", { status: "done" });
  // a comma decimal is the same as a dot one
  const comma = startFields({ maxBudgetUsd: "2,5", maxHours: "1,5" });
  assert.equal((await post(url, "same-origin", comma)).status, 303);
  assert.deepEqual(started[1]?.limits, { maxTurns: 1, maxBudgetUsd: 2.5, maxHours: 1.5 });
});

const allowed = (summary: string, patch: Partial<Decision> = {}): Decision => ({
  verdict: { kind: "allow", reason: "go ahead" }, summary, basis: "none", cardIds: [], needsOwner: false, ...patch,
});

/** /try on a fake clock and addresses; the model answers in turn from next, then allows with the request number. */
async function startTry(t: TestContext, translations?: Translations) {
  let time = Date.parse("2026-12-26T12:00:00.000Z");
  const asked: DecisionInput[] = [];
  const next: (Decision | Promise<Decision>)[] = [];
  const decide: Decide = async (input) => {
    asked.push(input);
    return next.shift() ?? allowed("gist", { verdict: { kind: "allow", reason: `answer ${asked.length}` } });
  };
  const server = await start(t, undefined, undefined, { decide, now: () => new Date(time), translations });
  const send = (body: string, address: string, site = "same-origin") =>
    fetch(`${server.pub}/try`, { method: "POST", body, headers: { "sec-fetch-site": site, "fly-client-ip": address } });
  const ask = async (call: number, address: string) => (await send(`call=${call}`, address)).text();
  const wait = (ms: number) => (time += ms);
  return { ...server, asked, next, send, ask, wait };
}

const SAVED = /Saved answer/;

test("/try: five buttons on the home page, no field for own text", async (t) => {
  const { pub, admin } = await start(t);
  const home = await (await fetch(`${pub}/`)).text();
  assert.equal(home.match(/<button name="call"/g)?.length, 5);
  assert.doesNotMatch(home, /<input|<textarea/);
  assert.equal((await post(`${admin}/try`, "same-origin", "call=1")).status, 404);
});

test("/try: a live decision with the phrases of the cards it cited; secrets are redacted", async (t) => {
  const { db, next, ask } = await startTry(t);
  db.addCards([card("d-0001", { why: "no Redis please, token=abc123secret" }), card("d-0002", { why: "unrelated phrase" })]);
  next.push(allowed("Add <Redis>", {
    verdict: { kind: "deny", reason: "refused before: token=abc123secret" }, basis: "cards", cardIds: ["d-0001"],
  }));
  const page = await ask(1, "203.0.113.1");
  const seen = textOf(page);
  assert.match(seen, /\[denied\] Add Redis for a job queue/); // gist is the button label, not model text (ADR-0029)
  assert.match(seen, /d-0001, 2026-12-26: “no Redis please/);
  assert.equal(page.match(/<button name="call"/g)?.length, 5);
  assert.doesNotMatch(page, /abc123secret|unrelated phrase|session:s1|Add &lt;Redis/);
  assert.doesNotMatch(page, SAVED);
});

test("/try: the card's phrase and the reason are in English instead of the original, in a saved answer too", async (t) => {
  const token = `ghp_${"a1B2".repeat(8)}`;
  const { db, next, ask } = await startTry(t, {
    "原文: The owner objects: password=[secret]": `Owner objects ${token}`,
    "原文: no <Redis> please": "keep <Redis> out",
    "unrelated phrase": "not cited",
  });
  db.addCards([card("d-0001", { why: "原文: no <Redis> please" }), card("d-0002", { why: "unrelated phrase" })]);
  const denied = allowed("Add a queue", {
    verdict: { kind: "deny", reason: "原文: The owner objects: password=hunter2" }, basis: "cards", cardIds: ["d-0001"],
  });
  next.push(denied, denied, denied, denied, denied);
  const pages: string[] = [];
  for (let i = 0; i < 6; i++) pages.push(await ask(1, "203.0.113.1"));
  assert.match(pages[5]!, SAVED);
  for (const page of [pages[0]!, pages[5]!]) {
    assert.match(page, /<p>Deputy: Owner objects \[secret\]<\/p>/);
    assert.match(page, /“keep &lt;Redis&gt; out”/);
    assert.doesNotMatch(page, /原文: The owner objects|原文: no/);
    assert.ok(!page.includes(token));
    assert.doesNotMatch(page, /not cited/);
  }
});

test("/try: a foreign number and own text do not reach the model", async (t) => {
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

test("/try: five checks an hour per address, then the saved answer without a model request", async (t) => {
  const { asked, ask, wait } = await startTry(t);
  for (let i = 0; i < 5; i++) assert.doesNotMatch(await ask(1, "203.0.113.1"), SAVED);
  const sixth = await ask(1, "203.0.113.1");
  assert.match(sixth, SAVED);
  assert.match(sixth, /answer 5/);
  assert.match(await ask(2, "203.0.113.1"), /no saved answer for this call/);
  assert.equal(asked.length, 5);
  assert.doesNotMatch(await ask(1, "203.0.113.2"), SAVED); // another address
  wait(3_600_001);
  assert.doesNotMatch(await ask(1, "203.0.113.1"), SAVED);
  assert.equal(asked.length, 7);
});

test("/try: two hundred checks a day for everyone", async (t) => {
  const { asked, ask, wait } = await startTry(t);
  for (let i = 0; i < 200; i++) await ask(1, `198.51.100.${i}`);
  assert.equal(asked.length, 200);
  wait(23 * 3_600_000);
  assert.match(await ask(1, "203.0.113.1"), SAVED);
  assert.equal(asked.length, 200);
  wait(3_600_001);
  assert.doesNotMatch(await ask(1, "203.0.113.1"), SAVED);
});

test("/try: simultaneous requests do not get around the limit", async (t) => {
  const { asked, next, ask } = await startTry(t);
  const gate = deferred<Decision>();
  for (let i = 0; i < 5; i++) next.push(gate.promise);
  const all = Array.from({ length: 8 }, () => ask(1, "203.0.113.1"));
  // three extra ones answer at once while the first five wait for the model
  let early = 0;
  const limited = deferred<void>();
  for (const reply of all) {
    void reply.then((page) => {
      if (/limit of live checks/.test(page) && ++early === 3) limited.resolve();
    });
  }
  await limited.promise;
  gate.resolve(allowed("answer"));
  await Promise.all(all);
  assert.equal(asked.length, 5);
});

test("/try: a model failure counts as a check and does not overwrite the saved answer", async (t) => {
  const { next, ask } = await startTry(t);
  await ask(1, "203.0.113.1");
  next.push(allowed("failure", { verdict: { kind: "hold", reason: "No decision received" }, basis: "error" }));
  assert.match(await ask(1, "203.0.113.1"), /\[held\]/);
  for (let i = 0; i < 3; i++) next.push(allowed("failure", { basis: "error" }));
  for (let i = 0; i < 3; i++) await ask(1, "203.0.113.1");
  const saved = await ask(1, "203.0.113.1");
  assert.match(saved, SAVED);
  assert.match(saved, /answer 1/);
});

test("/try: the address is stored in the database only as a hash", async (t) => {
  const dbPath = tempDb(t);
  mkdirSync(dirname(dbPath));
  const db = openDb(dbPath);
  const servers = listen({ db, night, decide: async () => allowed("yes") }, { admin: 0, http: 0 });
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

/** The real night; only Sprites and the fork's runner are fake: it remembers three events of the source night. */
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
            result: "done", costUsd: 0.1, turns: 1,
          };
        },
      }),
      keepAwake: { hold: async () => {}, release: async () => {} },
      now: () => new Date(), // the database has the same clock: otherwise the night limit runs out before resume
      newId: () => `n${++ids}`,
    }));
  const { db, admin } = await start(t, undefined, undefined, { nightFor });
  addRun(db, "r1", "task");
  db.updateRun("r1", { sessionId: "s1", status: "done" });
  const decided = (id: string, checkpointId?: string, category: "dependency" | "question" = "dependency") => {
    const input = category === "question"
      ? { questions: [{ question: "Queue?", options: [{ label: "Redis" }, { label: "Postgres" }] }] }
      : { command: "npm i ioredis" };
    db.createDecision({ id, runId: "r1", toolUseId: `t-${id}`, category, tool: "Bash", input });
    db.recordResult(id, {
      summary: id, verdict: { kind: "deny", reason: "no" }, checkpointId,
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

test("AC-35: a warning before the press; the reason becomes a card; both versions are in the reports", async (t) => {
  const { db, decided, redo, read, platform, requests } = await redoStand(t);
  decided("d1", "d1");
  const before = await read("/runs/r1");
  assert.match(before, /will be built again[\s\S]*<button>Redo<\/button>/);
  assert.doesNotMatch(before, /replaceFork|Two versions/);

  const res = await redo("d1", { reason: "Redis is <fine>" });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/runs/n1");
  assert.deepEqual(platform, ["fork work d1 redo-n1"]);
  assert.equal(requests[0]?.mode, "resume");
  assert.match(await read("/cards"), /d1[\s\S]*“Redis is &lt;fine&gt;”/);
  for (const path of ["/runs/r1", "/runs/n1"]) {
    const body = await read(path);
    assert.match(body, /href="\/runs\/r1">Original version/, path);
    assert.match(body, /href="\/runs\/n1">Redone version/, path);
    assert.match(body, /-s work --recursive[\s\S]*-s redo-n1 --recursive/, path);
  }
  assert.match(textOf(await read("/runs/r1")), /You asked for a redo: “Redis is &lt;fine&gt;”/);
  assert.match(textOf(await read("/runs/n1")), /Redo Can’t redo: this is already a redo/);

  db.updateRun("n1", { appUrl: "https://redo.example" });
  assert.match(await read("/runs/r1"), /href="https:\/\/redo\.example">Open the app/);
});

test("AC-35: the previous fork is deleted only after confirmation", async (t) => {
  const { decided, redo, read, platform } = await redoStand(t);
  decided("d1", "d1");
  await redo("d1", { reason: "Redis is fine" });
  assert.match(await read("/runs/r1"), /name="replaceFork" value="1" required>\s*<span>Delete the previous fork \(Sprite redo-n1/);

  const refused = await redo("d1", { reason: "once more" });
  assert.equal(refused.status, 409);
  assert.match(await refused.text(), /confirm deleting it/);
  assert.equal(platform.length, 1);

  assert.equal((await redo("d1", { reason: "once more", replaceFork: "1" })).status, 303);
  assert.equal(platform[1], "destroy redo-n1");
  assert.match(await read("/runs/n1"), /The fork was deleted/);
  assert.doesNotMatch(await read("/runs/r1"), /redo-n1/);
});

test("redo: without a checkpoint the button is disabled with a reason; a foreign POST and an empty reason do not pass", async (t) => {
  const { decided, redo, read, platform } = await redoStand(t);
  decided("d1");
  decided("d2", "d2");
  assert.match(await read("/runs/r1"), /disabled>Redo<\/button> <small>Can’t redo: there is no checkpoint: 503 storage_busy/);
  assert.equal((await redo("d2", { reason: "yes" }, "cross-site")).status, 403);
  assert.equal((await redo("no", { reason: "yes" })).status, 404);
  for (const [id, fields, problem] of [
    ["d1", { reason: "yes" }, /no checkpoint/],
    ["d2", { reason: " " }, /write a reason/],
  ] as const) {
    const res = await redo(id, fields);
    assert.equal(res.status, 409);
    assert.match(await res.text(), problem);
  }
  assert.deepEqual(platform, []);
});

test("redo of a question: the new option from the form goes into resume and into the card", async (t) => {
  const { db, decided, redo, read, requests } = await redoStand(t);
  decided("d1", "d1", "question");
  assert.match(await read("/runs/r1"), /type="radio" name="answer-0"\s+value="Postgres" required/);
  assert.equal((await redo("d1", { reason: "simpler", "answer-0": "Postgres" })).status, 303);
  const [request] = requests;
  assert.ok(request?.mode === "resume");
  assert.deepEqual(request.verdict.answers, { "Queue?": "Postgres" });
  assert.equal(db.listCards()[0]?.chosen, "Postgres");
});

test("redo of a question: an input without options does not break the report, the button is disabled with a reason", async (t) => {
  const { db, redo, read, platform } = await redoStand(t);
  const inputs = [
    { questions: [{ question: "Queue?" }] },
    { questions: [{ question: "Queue?", options: "Redis" }] },
    { questions: [{ question: "Queue?", options: [] }] },
    { questions: [null] },
    { questions: "Queue?" },
    { questions: [] },
    null,
  ];
  inputs.forEach((input, i) => {
    const id = `q${i}`;
    db.createDecision({ id, runId: "r1", toolUseId: `t-${id}`, category: "question", tool: "AskUserQuestion", input });
    db.recordResult(id, { summary: id, verdict: { kind: "hold", reason: "unclear" }, checkpointId: id });
    db.setDecisionStatus(id, "decided");
  });
  const body = await read("/runs/r1");
  assert.equal(body.match(/disabled>Redo<\/button> <small>Can’t redo: the question was saved without answer options/g)?.length, inputs.length);
  for (const i of inputs.keys()) assert.equal((await redo(`q${i}`, { reason: "yes", "answer-0": "Redis" })).status, 409);
  assert.deepEqual(platform, []);
});

test("slipped: its own heading and file list, “Agree” is there, “Redo” is not", async (t) => {
  const { db, admin, pub } = await start(t);
  addRun(db, "r1", "task");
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
