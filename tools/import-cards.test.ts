import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { Card } from "../src/contract.ts";
import { formatReports, importCards, readSessions, type Files, type Fragment } from "./import-cards.ts";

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
    await assert.rejects(readSessions(args, root, files), /--include <папка проекта>=<тип проекта>/);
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
  assert.deepEqual(reports[1]!.skipped, { "папка проекта не найдена": 1 });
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
      "запись другого проекта": 12 - 3 * whys.length - 3,
      "запись без cwd": 3,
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
  assert.deepEqual(reports[0]!.skipped, { "запись другого проекта": 1, "отказ без сообщения владельца": 1 });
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
    kind: "answer", source: "session:s1:2", date: "2026-12-20T10:00:00Z", projectType: "хакатон",
    question: "Очередь?", options: ["Redis", "Postgres (Recommended)"], recommended: "Postgres (Recommended)",
    chosen: "хватит таблицы", rejected: ["Redis", "Postgres (Recommended)"], why: "хватит таблицы",
  });
  assert.equal(fragments[1]!.source, "session:s1:2#2");
  assert.deepEqual(fragments[1]!.kind === "answer" && fragments[1]!.rejected, ["сборку"]);
  assert.equal(reports[0]!.answers, 2);
  assert.deepEqual(reports[0]!.skipped, { "вопрос без ответа": 1 });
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
  assert.deepEqual(reports[0]!.skipped, { "ответ не читается": 2, "вопрос без ответа": 1 });
});

test("отказ без сообщения в одном файле засчитан по копии с сообщением, и только раз", async () => {
  const head = [use("t1", "Bash", {}), refusal("t1")];
  for (const [first, second] of [[head, [...head, say("нет")]], [[...head, say("нет")], head]]) {
    const root = await home({ "-w-shop/a.jsonl": first!, "-w-shop/b.jsonl": second! });
    const { fragments, reports } = await readSessions(["--include", "/w/shop=хакатон"], root);
    assert.equal(fragments.length, 1);
    assert.equal(reports[0]!.rejections, 1);
    assert.equal(reports[0]!.skipped["отказ без сообщения владельца"], undefined);
  }
  const root = await home({ "-w-shop/a.jsonl": head, "-w-shop/b.jsonl": head });
  const { reports } = await readSessions(["--include", "/w/shop=хакатон"], root);
  assert.deepEqual(reports[0]!.skipped, { "отказ без сообщения владельца": 1 });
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
    kind: "rejection", source: "session:s1:2", date: "2026-12-20T10:00:00Z", projectType: "хакатон",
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
  assert.deepEqual(reports[0]!.skipped, { "отказ без сообщения владельца": 2, "строка не читается": 1 });
  assert.match(formatReports(reports), /отказов 0\n/);
  assert.match(formatReports(reports), /\n {2}пропущено — отказ без сообщения владельца: 2/);
});

test("копия истории в продолженной сессии не считается дважды", async () => {
  const lines = [use("t1", "Bash", {}), refusal("t1"), say("нет")];
  const root = await home({ "-w-shop/a.jsonl": lines, "-w-shop/b.jsonl": lines });
  const { fragments, reports } = await readSessions(["--include", "/w/shop=хакатон"], root);
  assert.equal(fragments.length, 1);
  assert.deepEqual(reports[0]!.skipped, { "повтор из продолженной сессии": 1 });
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
  assert.equal(seen[0]!.why, "ключ [секрет] не свети");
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
  assert.deepEqual(reports[0]!.skipped, { "отказ без сообщения владельца": 1 });
});
