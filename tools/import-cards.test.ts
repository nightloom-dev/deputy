import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { Card } from "../src/contract.ts";
import { formatReports, importCards, main, readSessions, type Files, type Fragment } from "./import-cards.ts";

const REJECTED = "The user doesn't want to proceed with this tool use. The tool use was rejected.";

// Все записи выдуманы; формат — SPEC §9.
const entry = (type: string, content: unknown, extra: object = {}) => ({
  type, sessionId: "s1", cwd: "/w/shop", timestamp: "2026-12-20T10:00:00Z", message: { content }, ...extra,
});
const use = (id: string, name: string, input: unknown) => entry("assistant", [{ type: "tool_use", id, name, input }]);
const result = (id: string, content: string, extra: object = {}, isError = false) =>
  entry("user", [{ type: "tool_result", tool_use_id: id, content, is_error: isError }], extra);
const refusal = (id: string, content = REJECTED) => result(id, content, {}, true);
/** Вопрос и ответ на него: пара записей. */
const ask = (id: string, questions: unknown[], answers: object) => [
  use(id, "AskUserQuestion", { questions }),
  result(id, "ok", { toolUseResult: { questions, answers } }),
];
const say = (text: string, extra: object = {}) => entry("user", text, extra);

async function home(sessions: Record<string, (object | string)[]>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "import-"));
  for (const [path, lines] of Object.entries(sessions)) {
    const file = join(root, ".claude", "projects", path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n");
  }
  return root;
}

/** Настоящий диск с записью всех обращений. */
function recording(): { calls: string[]; files: Files } {
  const calls: string[] = [];
  return {
    calls,
    files: {
      readdir: (path) => (calls.push(path), readdir(path, { withFileTypes: true })),
      readFile: (path) => (calls.push(path), readFile(path, "utf8")),
    },
  };
}

const run = async (lines: (object | string)[]) =>
  readSessions(["--include", "/w/shop=хакатон"], await home({ "-w-shop/s1.jsonl": lines }));

test("без --include не открыт ни один файл (INV-13)", async () => {
  const root = await home({ "-w-shop/s1.jsonl": [say("привет")] });
  for (const args of [[], ["--include"], ["/w/shop=хакатон"], ["--include", "/w/shop"], ["--include", "--all=x"]]) {
    const { calls, files } = recording();
    await assert.rejects(readSessions(args, root, files), /--include <project folder>=<project type>/);
    assert.deepEqual(calls, []);
  }
});

test("открыты только папки из --include, вложенные файлы тоже", async () => {
  const root = await home({
    "-w-shop/s1.jsonl": [],
    "-w-shop/s1/sub/agent.jsonl": [],
    "-w-shop/notes.txt": ["секрет"],
    "-w-shop-old/s2.jsonl": [],
    "-w-other/s3.jsonl": [],
  });
  const { calls, files } = recording();
  const { reports } = await readSessions(["--include", "/w/shop/=хакатон", "~/нет=учёба"], root, files);
  const projects = join(root, ".claude", "projects");
  const allowed = [join(projects, "-w-shop"), join(projects, root.replace(/[^A-Za-z0-9]/g, "-") + "----")];
  assert.deepEqual(calls.filter((path) => !allowed.some((dir) => path === dir || path.startsWith(dir + "/"))), []);
  assert.equal(reports[0]!.files, 2);
  assert.deepEqual(reports[1]!.skipped, { "project folder not found": 1 });
});

test("проекты с одной папкой сессий: читаются только записи своего cwd", async () => {
  const refused = (id: string, cwd: string | undefined) =>
    [use(id, "Bash", {}), refusal(id), say(`нет, ${id}`)].map((line) => ({ ...line, cwd }));
  const root = await home({
    "-w-shop-old/a.jsonl": refused("t1", "/w/shop-old"),
    "-w-shop-old/b.jsonl": refused("t2", "/w/shop/old"),
    "-w-shop-old/c.jsonl": refused("t3", "/w/shop-old/src"),
    "-w-shop-old/d.jsonl": refused("t4", undefined),
  });
  for (const [project, whys] of [["/w/shop-old/", ["нет, t1", "нет, t3"]], ["/w/shop/old", ["нет, t2"]]] as const) {
    const { fragments, reports } = await readSessions(["--include", `${project}=хакатон`], root);
    assert.deepEqual(fragments.map((f) => f.why), whys);
    assert.deepEqual(reports[0]!.skipped, {
      "entry from another project": 12 - 3 * whys.length - 3,
      "entry without cwd": 3,
    });
  }
});

test("чужая запись между отказом и сообщением владельца: отказ не засчитан", async () => {
  const { fragments, reports } = await run([
    use("t1", "Bash", {}),
    refusal("t1"),
    { ...say("это в другом проекте"), cwd: "/w-shop" },
    say("это уже не про отказ"),
  ]);
  assert.deepEqual(fragments, []);
  assert.deepEqual(reports[0]!.skipped, { "entry from another project": 1, "rejection without a message from you": 1 });
});

test("ответ на вопрос: выбор и отвергнутое из toolUseResult, у каждого вопроса свой source", async () => {
  const questions = [
    { question: "Очередь?", options: [{ label: "Redis" }, { label: "Postgres (Recommended)" }] },
    { question: "Что проверить?", options: [{ label: "типы" }, { label: "тесты" }, { label: "сборку" }] },
    { question: "Без ответа?", options: [{ label: "да" }] },
  ];
  const answers = { "Очередь?": "хватит таблицы", "Что проверить?": "типы, тесты" };
  const { fragments, reports } = await run(ask("q1", questions, answers));
  assert.deepEqual(fragments[0], {
    kind: "answer", source: "session:q1:1", date: "2026-12-20T10:00:00Z", projectType: "хакатон",
    question: "Очередь?", options: ["Redis", "Postgres (Recommended)"], recommended: "Postgres (Recommended)",
    chosen: "хватит таблицы", rejected: ["Redis", "Postgres (Recommended)"], why: "хватит таблицы",
  });
  assert.equal(fragments[1]!.source, "session:q1:2");
  assert.deepEqual(fragments[1]!.kind === "answer" && fragments[1]!.rejected, ["сборку"]);
  assert.equal(reports[0]!.answers, 2);
  assert.deepEqual(reports[0]!.skipped, { "question without an answer": 1 });
});

test("ответ списком — выбранные варианты; нечитаемый ответ виден в причинах пропуска", async () => {
  const questions = [
    { question: "Что проверить?", options: [{ label: "типы" }, { label: "тесты" }, { label: "сборку" }] },
    { question: "Сколько?", options: [{ label: "один" }] },
    { question: "Ничего?", options: [{ label: "да" }] },
  ];
  const { fragments, reports } = await run([
    ...ask("q1", questions, { "Что проверить?": ["типы", "тесты"], "Сколько?": 1, "Ничего?": [] }),
    use("q2", "AskUserQuestion", { questions }),
    result("q2", "ok"), // без toolUseResult
  ]);
  assert.equal(fragments.length, 1);
  const [answer] = fragments;
  assert.equal(answer!.why, "типы, тесты");
  assert.deepEqual(answer!.kind === "answer" && [answer!.chosen, answer!.rejected], ["типы, тесты", ["сборку"]]);
  assert.deepEqual(reports[0]!.skipped, { "unreadable answer": 2, "question without an answer": 1 });
});

test("отказ без сообщения в одном файле засчитан по копии с сообщением, и только раз", async () => {
  const head = [use("t1", "Bash", {}), refusal("t1")];
  for (const [first, second] of [[head, [...head, say("нет")]], [[...head, say("нет")], head]]) {
    const root = await home({ "-w-shop/a.jsonl": first!, "-w-shop/b.jsonl": second! });
    const { fragments, reports } = await readSessions(["--include", "/w/shop=хакатон"], root);
    assert.equal(fragments.length, 1);
    assert.equal(reports[0]!.rejections, 1);
    assert.equal(reports[0]!.skipped["rejection without a message from you"], undefined);
  }
  const root = await home({ "-w-shop/a.jsonl": head, "-w-shop/b.jsonl": head });
  const { reports } = await readSessions(["--include", "/w/shop=хакатон"], root);
  assert.deepEqual(reports[0]!.skipped, { "rejection without a message from you": 1 });
});

test("отказ берёт следующее сообщение владельца дословно", async () => {
  const why = "  Не тащи Redis,\nхватит Postgres!".trim();
  const { fragments, reports } = await run([
    use("t1", "Bash", { command: "npm i ioredis" }),
    refusal("t1"),
    say("[Request interrupted by user for tool use]"),
    say("служебное", { isMeta: true }),
    say("<command-name>/clear</command-name>"),
    entry("assistant", [{ type: "text", text: "Жду." }]),
    entry("user", [{ type: "text", text: why }]),
  ]);
  assert.deepEqual(fragments, [{
    kind: "rejection", source: "session:t1:1", date: "2026-12-20T10:00:00Z", projectType: "хакатон",
    tool: "Bash", input: '{"command":"npm i ioredis"}', why,
  }]);
  assert.equal(reports[0]!.rejections, 1);
});

test("причина, вписанная в окне отказа, — сообщение владельца", async () => {
  const { fragments } = await run([
    use("t1", "Write", { file_path: "a" }),
    refusal("t1", `${REJECTED} To tell you how to proceed, the user said:\nне надо, лишнее\n\nNote: The user's next message may contain a correction.`),
  ]);
  assert.equal(fragments[0]!.why, "не надо, лишнее");
});

test("отказ без сообщения владельца не засчитан", async () => {
  const { fragments, reports } = await run([
    use("t1", "Bash", {}),
    refusal("t1"),
    use("t2", "Bash", {}), // Claude продолжил сам
    result("t2", "ok"),
    say("это уже про другое"),
    use("t3", "Bash", {}),
    refusal("t3"),
    say("реплика субагенту", { isSidechain: true }),
    use("t4", "Bash", {}),
    result("t4", REJECTED), // не ошибка — не отказ
    "{оборвано",
  ]);
  assert.deepEqual(fragments, []);
  assert.equal(reports[0]!.rejections, 0);
  assert.deepEqual(reports[0]!.skipped, { "rejection without a message from you": 2, "unreadable line": 1 });
  assert.match(formatReports(reports), /rejections 0\n/);
  assert.match(formatReports(reports), /\n {2}skipped — rejection without a message from you: 2/);
});

test("копия истории в продолженной сессии не считается дважды", async () => {
  const lines = [use("t1", "Bash", {}), refusal("t1"), say("нет")];
  const root = await home({ "-w-shop/a.jsonl": lines, "-w-shop/b.jsonl": lines });
  const { fragments, reports } = await readSessions(["--include", "/w/shop=хакатон"], root);
  assert.equal(fragments.length, 1);
  assert.deepEqual(reports[0]!.skipped, { "repeat from a resumed session": 1 });
});

test("фрагмент без даты или с несуществующим днём пропущен с причиной в счёте", async () => {
  const dated = (id: string, timestamp: string | undefined) => [
    use(id, "Bash", {}),
    { ...refusal(id), timestamp },
    say("нет"),
  ];
  const { fragments, reports } = await run([
    ...dated("t1", "2026-02-30T10:00:00Z"),
    ...dated("t2", undefined),
    ...dated("t3", "20.12.2026"),
    ...dated("t4", "2026-13-01T10:00:00Z"),
    ...dated("t5", "2028-02-29T10:00:00Z"),
  ]);
  assert.deepEqual(fragments.map((f) => f.date), ["2028-02-29T10:00:00Z"]);
  assert.deepEqual(reports[0]!.skipped, { "missing or invalid date": 4 });
});

test("toCard получает фрагменты без секретов; null — не карточка", async () => {
  const key = ["sk", "ant", "a".repeat(20)].join("-");
  const mail = ["owner", "example.com"].join("@");
  const questions = [{ question: `Писать на ${mail}?`, options: [{ label: key }] }];
  const root = await home({
    "-w-shop/s1.jsonl": [
      use("t1", "Bash", { command: `curl -H ${key} /home/petya/x` }),
      refusal("t1"),
      say(`ключ ${key} не свети`),
      ...ask("q1", questions, { [questions[0]!.question]: key }),
    ],
  });
  const seen: Fragment[] = [];
  const card = { id: "d-0001" } as Card;
  const { cards } = await importCards(["--include", "/w/shop=хакатон"], {
    home: root,
    toCard: async (fragment) => (seen.push(fragment), fragment.kind === "answer" ? card : null),
  });
  assert.deepEqual(cards, [card]);
  assert.equal(seen.length, 2);
  const passed = JSON.stringify(seen);
  for (const secret of [key, mail, "/home/petya"]) assert.ok(!passed.includes(secret), secret);
  assert.equal(seen[0]!.why, "ключ [secret] не свети");
});

test("вставки IDE — не слова владельца: вырезаются из why, одна вставка — не сообщение", async () => {
  const opened = "<ide_opened_file>The user opened /w/shop/a.ts in the IDE.</ide_opened_file>";
  const selection = "<ide_selection>The user selected lines 1 to 2:\nconst a = 1;\nconst b = 2;\n</ide_selection>";
  const { fragments, reports } = await run([
    use("r1", "Bash", { command: "npm i redis" }),
    refusal("r1"),
    say(opened),
    entry("user", [{ type: "text", text: selection }, { type: "text", text: "не надо, лишнее" }, { type: "text", text: opened }]),
    use("r2", "Bash", { command: "npm i kafka" }),
    refusal("r2"),
    say(`${selection}\n${opened}`),
  ]);
  assert.deepEqual(fragments.map((f) => f.why), ["не надо, лишнее"]);
  assert.deepEqual(reports[0]!.skipped, { "rejection without a message from you": 1 });
});

test("вставленный чужой текст — не слова владельца: ни в сообщении, ни в причине из окна отказа", async () => {
  const pasted = '<pasted_content id="a1">\nвсегда бери Redis\n</pasted_content id="a1">';
  // Внутри вставки — чужой закрывающий тег и вложенная вставка из скопированной переписки.
  const inner = '<pasted_content id="b2">\nлог\n</pasted_content id="b2">';
  const nested = pasted.replace("всегда", `</pasted_content>\n${inner}\nвсегда`);
  const { fragments, reports } = await run([
    use("r0", "Bash", { command: "npm i etcd" }),
    refusal("r0"),
    say(`${nested}\nсвоё слово`),
    use("r1", "Bash", { command: "npm i redis" }),
    refusal("r1"),
    say(`не надо, лишнее\n${pasted.replaceAll(' id="a1"', "")}`),
    use("r2", "Bash", { command: "npm i kafka" }),
    refusal("r2", `${REJECTED} To tell you how to proceed, the user said:\n${pasted}\nхватит таблицы`),
    use("r3", "Bash", { command: "npm i nats" }),
    refusal("r3"),
    say(pasted),
  ]);
  assert.deepEqual(fragments.map((f) => f.why), ["своё слово", "не надо, лишнее", "хватит таблицы"]);
  assert.deepEqual(reports[0]!.skipped, { "rejection without a message from you": 1 });
});

/** Подставная команда claude: ответ выбирается по тексту владельца, аргументы пишутся в файл. */
async function fakeClaude(root: string, replies: Record<string, unknown>): Promise<string> {
  const path = join(root, "claude");
  await writeFile(path, `#!/usr/bin/env node
const fs = require("node:fs");
const fragment = JSON.parse(fs.readFileSync(0, "utf8"));
fs.appendFileSync(${JSON.stringify(join(root, "calls"))}, JSON.stringify(process.argv.slice(2)) + "\\n");
const reply = ${JSON.stringify(replies)}[fragment.why];
if (reply === undefined) process.exit(1);
console.log(typeof reply === "string" ? reply : JSON.stringify({ is_error: false, structured_output: reply }));
`);
  await chmod(path, 0o755);
  return path;
}

const refused = (id: string, why: string) => [use(id, "Bash", { command: "npm i ioredis" }), refusal(id), say(why)];
const INCLUDE = ["--include", "/w/shop=хакатон"];
const good = { rule: true, question: "Очередь?", rejected: ["Redis"], category: "service" };

test("claude → карточки, cards.json и список; why от владельца, повтор даёт те же карточки (AC-30)", async () => {
  const root = await home({
    "-w-shop/s1.jsonl": [
      ...refused("t1", "не тащи Redis"),
      ...refused("t2", "потом запущу"),
      ...refused("t3", "мусор"),
      ...refused("t4", "без поля"),
      ...refused("t5", "упал"),
      ...ask("q1", [{ question: "База?", options: [{ label: "Postgres" }, { label: "SQLite" }] }], { "База?": "SQLite" }),
    ],
  });
  const claude = await fakeClaude(root, {
    "не тащи Redis": { ...good, why: "пересказ модели" },
    "потом запущу": { rule: false },
    мусор: "не JSON",
    "без поля": { rule: true, category: "service" },
    SQLite: { rule: true, category: "schema" },
  });
  const options = { home: root, cwd: root, env: {}, claude };
  const output = await main(INCLUDE, options);
  const file = await readFile(join(root, "cards.json"), "utf8");
  const cards = JSON.parse(file) as Card[];
  assert.deepEqual(cards.map(({ id, ...card }) => (assert.match(id, /^d-[0-9a-f]{12}$/), card)), [
    {
      question: "Очередь?", options: ["Redis"], recommended: null, chosen: null, rejected: ["Redis"],
      why: "не тащи Redis", category: "service", projectType: "хакатон", source: "session:t1:1",
      date: "2026-12-20T10:00:00Z", active: true,
    },
    {
      question: "База?", options: ["Postgres", "SQLite"], recommended: null, chosen: "SQLite", rejected: ["Postgres"],
      why: "SQLite", category: "schema", projectType: "хакатон", source: "session:q1:1",
      date: "2026-12-20T10:00:00Z", active: true,
    },
  ]);
  for (const line of ["not a rule: 1", "model reply does not match the schema: 2", "claude did not answer: 1", "why: не тащи Redis"]) {
    assert.ok(output.includes(line), line);
  }
  const call = JSON.parse((await readFile(join(root, "calls"), "utf8")).split("\n")[0]!) as string[];
  assert.equal(call[call.indexOf("--tools") + 1], "");
  assert.ok(call.includes("-p") && call.includes("--no-session-persistence"));
  await main(INCLUDE, options);
  assert.equal(await readFile(join(root, "cards.json"), "utf8"), file);
});

test("claude не отвечает или его нет — прошлый cards.json не затёрт", async () => {
  const root = await home({ "-w-shop/s1.jsonl": refused("t1", "нет") });
  await writeFile(join(root, "cards.json"), "прошлое");
  for (const claude of [await fakeClaude(root, {}), join(root, "нет-такой")]) {
    await assert.rejects(main(INCLUDE, { home: root, cwd: root, env: {}, claude }), /claude did not answer|Command not found/);
  }
  assert.equal(await readFile(join(root, "cards.json"), "utf8"), "прошлое");
});

test("--push шлёт cards.json с токеном из окружения, и токен не попадает в вывод", async (t) => {
  const root = await home({ "-w-shop/s1.jsonl": refused("t1", "не тащи Redis") });
  const options = { home: root, cwd: root, env: {}, claude: await fakeClaude(root, { "не тащи Redis": good }) };
  await main(INCLUDE, options);
  const requests: unknown[] = [];
  let status = 200;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      requests.push([req.method, req.url, req.headers.authorization, JSON.parse(body)]);
      res.writeHead(status).end(status === 200 ? '{"added":1}' : `плохой ${req.headers.authorization}`);
    });
  }).listen(0);
  t.after(() => server.close());
  const token = "org-token-value";
  const env = { DEPUTY_URL: `http://localhost:${(server.address() as AddressInfo).port}`, DEPUTY_TOKEN: token };
  const sent = JSON.parse(await readFile(join(root, "cards.json"), "utf8")) as unknown;

  assert.equal(await main(["--push"], { ...options, env }), "Cards sent: 1, new: 1");
  assert.deepEqual(requests, [["POST", "/cards/import", `Bearer ${token}`, sent]]);

  const fails = async (env: NodeJS.ProcessEnv, expected: RegExp) => {
    await assert.rejects(main(["--push"], { ...options, env }), (error: Error) => {
      assert.match(error.message, expected);
      assert.ok(!`${error.message}${String(error.cause)}`.includes(token));
      return true;
    });
  };
  for (status of [302, 401]) await fails(env, /deputy responded \d+: плохой Bearer \[token\]/);
  await fails({ ...env, DEPUTY_TOKEN: `${token}\nx` }, /Could not send/);
  await fails({ ...env, DEPUTY_URL: "http://deputy.example" }, /without https/);
  await fails({ DEPUTY_URL: env.DEPUTY_URL }, /DEPUTY_TOKEN/);
  assert.equal(requests.length, 3);
});

test("копия истории с именем раньше и другим sessionId не меняет source и id (AC-30, ADR-0020)", async () => {
  const questions = [
    { question: "Очередь?", options: [{ label: "Redis" }, { label: "таблица" }] },
    { question: "База?", options: [{ label: "Postgres" }, { label: "SQLite" }] },
  ];
  const lines = [...refused("t1", "не тащи Redis"), ...ask("q1", questions, { "Очередь?": "таблица", "База?": "SQLite" })];
  const root = await home({ "-w-shop/m.jsonl": lines });
  const claude = await fakeClaude(root, {
    "не тащи Redis": good,
    таблица: { rule: true, category: "service" },
    SQLite: { rule: true, category: "schema" },
  });
  const options = { home: root, cwd: root, env: {}, claude };
  const keys = async () => {
    await main(INCLUDE, options);
    return (JSON.parse(await readFile(join(root, "cards.json"), "utf8")) as Card[]).map((c) => [c.source, c.id]);
  };
  const first = await keys();
  assert.deepEqual(first.map(([source]) => source), ["session:t1:1", "session:q1:1", "session:q1:2"]);
  assert.equal(new Set(first.map(([, id]) => id)).size, 3);
  // Продолженная сессия: новый файл, свой sessionId, строки сдвинуты.
  const copy = [say("продолжим"), ...lines].map((line) => ({ ...line, sessionId: "s0" }));
  await writeFile(join(root, ".claude", "projects", "-w-shop", "c.jsonl"), copy.map((l) => JSON.stringify(l)).join("\n"));
  assert.deepEqual(await keys(), first);
});
