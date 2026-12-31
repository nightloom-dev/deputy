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

// All entries are made up; format: SPEC §9.
const entry = (type: string, content: unknown, extra: object = {}) => ({
  type, sessionId: "s1", cwd: "/w/shop", timestamp: "2026-12-20T10:00:00Z", message: { content }, ...extra,
});
const use = (id: string, name: string, input: unknown) => entry("assistant", [{ type: "tool_use", id, name, input }]);
const result = (id: string, content: string, extra: object = {}, isError = false) =>
  entry("user", [{ type: "tool_result", tool_use_id: id, content, is_error: isError }], extra);
const refusal = (id: string, content = REJECTED) => result(id, content, {}, true);
/** A question and its answer: a pair of entries. */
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

/** A real disk that records every access. */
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
  readSessions(["--include", "/w/shop=hackathon"], await home({ "-w-shop/s1.jsonl": lines }));

test("without --include not a single file is opened (INV-13)", async () => {
  const root = await home({ "-w-shop/s1.jsonl": [say("hello")] });
  for (const args of [[], ["--include"], ["/w/shop=hackathon"], ["--include", "/w/shop"], ["--include", "--all=x"]]) {
    const { calls, files } = recording();
    await assert.rejects(readSessions(args, root, files), /--include <project folder>=<project type>/);
    assert.deepEqual(calls, []);
  }
});

test("only folders from --include are opened, nested files too", async () => {
  const root = await home({
    "-w-shop/s1.jsonl": [],
    "-w-shop/s1/sub/agent.jsonl": [],
    "-w-shop/notes.txt": ["secret"],
    "-w-shop-old/s2.jsonl": [],
    "-w-other/s3.jsonl": [],
  });
  const { calls, files } = recording();
  const { reports } = await readSessions(["--include", "/w/shop/=hackathon", "~/日本語=study"], root, files);
  const projects = join(root, ".claude", "projects");
  const allowed = [join(projects, "-w-shop"), join(projects, root.replace(/[^A-Za-z0-9]/g, "-") + "----")];
  assert.deepEqual(calls.filter((path) => !allowed.some((dir) => path === dir || path.startsWith(dir + "/"))), []);
  assert.equal(reports[0]!.files, 2);
  assert.deepEqual(reports[1]!.skipped, { "project folder not found": 1 });
});

test("projects with one session folder: only entries of their own cwd are read", async () => {
  const refused = (id: string, cwd: string | undefined) =>
    [use(id, "Bash", {}), refusal(id), say(`no, ${id}`)].map((line) => ({ ...line, cwd }));
  const root = await home({
    "-w-shop-old/a.jsonl": refused("t1", "/w/shop-old"),
    "-w-shop-old/b.jsonl": refused("t2", "/w/shop/old"),
    "-w-shop-old/c.jsonl": refused("t3", "/w/shop-old/src"),
    "-w-shop-old/d.jsonl": refused("t4", undefined),
  });
  for (const [project, whys] of [["/w/shop-old/", ["no, t1", "no, t3"]], ["/w/shop/old", ["no, t2"]]] as const) {
    const { fragments, reports } = await readSessions(["--include", `${project}=hackathon`], root);
    assert.deepEqual(fragments.map((f) => f.why), whys);
    assert.deepEqual(reports[0]!.skipped, {
      "entry from another project": 12 - 3 * whys.length - 3,
      "entry without cwd": 3,
    });
  }
});

test("a foreign entry between a rejection and the message of the owner: the rejection does not count", async () => {
  const { fragments, reports } = await run([
    use("t1", "Bash", {}),
    refusal("t1"),
    { ...say("this is in another project"), cwd: "/w-shop" },
    say("this is not about the rejection anymore"),
  ]);
  assert.deepEqual(fragments, []);
  assert.deepEqual(reports[0]!.skipped, { "entry from another project": 1, "rejection without a message from you": 1 });
});

test("answer to a question: chosen and rejected from toolUseResult, each question has its own source", async () => {
  const questions = [
    { question: "Queue?", options: [{ label: "Redis" }, { label: "Postgres (Recommended)" }] },
    { question: "What to check?", options: [{ label: "types" }, { label: "tests" }, { label: "the build" }] },
    { question: "No answer?", options: [{ label: "yes" }] },
  ];
  const answers = { "Queue?": "a table is enough", "What to check?": "types, tests" };
  const { fragments, reports } = await run(ask("q1", questions, answers));
  assert.deepEqual(fragments[0], {
    kind: "answer", source: "session:q1:1", date: "2026-12-20T10:00:00Z", projectType: "hackathon",
    question: "Queue?", options: ["Redis", "Postgres (Recommended)"], recommended: "Postgres (Recommended)",
    chosen: "a table is enough", rejected: ["Redis", "Postgres (Recommended)"], why: "a table is enough",
  });
  assert.equal(fragments[1]!.source, "session:q1:2");
  assert.deepEqual(fragments[1]!.kind === "answer" && fragments[1]!.rejected, ["the build"]);
  assert.equal(reports[0]!.answers, 2);
  assert.deepEqual(reports[0]!.skipped, { "question without an answer": 1 });
});

test("a list answer means the chosen options; an unreadable answer shows in the skip reasons", async () => {
  const questions = [
    { question: "What to check?", options: [{ label: "types" }, { label: "tests" }, { label: "the build" }] },
    { question: "How many?", options: [{ label: "one" }] },
    { question: "Nothing?", options: [{ label: "yes" }] },
  ];
  const { fragments, reports } = await run([
    ...ask("q1", questions, { "What to check?": ["types", "tests"], "How many?": 1, "Nothing?": [] }),
    use("q2", "AskUserQuestion", { questions }),
    result("q2", "ok"), // without toolUseResult
  ]);
  assert.equal(fragments.length, 1);
  const [answer] = fragments;
  assert.equal(answer!.why, "types, tests");
  assert.deepEqual(answer!.kind === "answer" && [answer!.chosen, answer!.rejected], ["types, tests", ["the build"]]);
  assert.deepEqual(reports[0]!.skipped, { "unreadable answer": 2, "question without an answer": 1 });
});

test("a rejection without a message in one file counts by the copy with a message, and only once", async () => {
  const head = [use("t1", "Bash", {}), refusal("t1")];
  for (const [first, second] of [[head, [...head, say("no")]], [[...head, say("no")], head]]) {
    const root = await home({ "-w-shop/a.jsonl": first!, "-w-shop/b.jsonl": second! });
    const { fragments, reports } = await readSessions(["--include", "/w/shop=hackathon"], root);
    assert.equal(fragments.length, 1);
    assert.equal(reports[0]!.rejections, 1);
    assert.equal(reports[0]!.skipped["rejection without a message from you"], undefined);
  }
  const root = await home({ "-w-shop/a.jsonl": head, "-w-shop/b.jsonl": head });
  const { reports } = await readSessions(["--include", "/w/shop=hackathon"], root);
  assert.deepEqual(reports[0]!.skipped, { "rejection without a message from you": 1 });
});

test("a rejection takes the next message of the owner verbatim", async () => {
  const why = "  no Redis please,\nPostgres is enough!".trim();
  const { fragments, reports } = await run([
    use("t1", "Bash", { command: "npm i ioredis" }),
    refusal("t1"),
    say("[Request interrupted by user for tool use]"),
    say("service", { isMeta: true }),
    say("<command-name>/clear</command-name>"),
    entry("assistant", [{ type: "text", text: "Waiting." }]),
    entry("user", [{ type: "text", text: why }]),
  ]);
  assert.deepEqual(fragments, [{
    kind: "rejection", source: "session:t1:1", date: "2026-12-20T10:00:00Z", projectType: "hackathon",
    tool: "Bash", input: '{"command":"npm i ioredis"}', why,
  }]);
  assert.equal(reports[0]!.rejections, 1);
});

test("a reason typed into the rejection dialog is a message of the owner", async () => {
  const { fragments } = await run([
    use("t1", "Write", { file_path: "a" }),
    refusal("t1", `${REJECTED} To tell you how to proceed, the user said:\nno, not needed\n\nNote: The user's next message may contain a correction.`),
  ]);
  assert.equal(fragments[0]!.why, "no, not needed");
});

test("a rejection without a message of the owner does not count", async () => {
  const { fragments, reports } = await run([
    use("t1", "Bash", {}),
    refusal("t1"),
    use("t2", "Bash", {}), // Claude went on by itself
    result("t2", "ok"),
    say("this is about something else now"),
    use("t3", "Bash", {}),
    refusal("t3"),
    say("a line to a subagent", { isSidechain: true }),
    use("t4", "Bash", {}),
    result("t4", REJECTED), // not an error, not a rejection
    "{cut off",
  ]);
  assert.deepEqual(fragments, []);
  assert.equal(reports[0]!.rejections, 0);
  assert.deepEqual(reports[0]!.skipped, { "rejection without a message from you": 2, "unreadable line": 1 });
  assert.match(formatReports(reports), /rejections 0\n/);
  assert.match(formatReports(reports), /\n {2}skipped — rejection without a message from you: 2/);
});

test("a copy of history in a resumed session is not counted twice", async () => {
  const lines = [use("t1", "Bash", {}), refusal("t1"), say("no")];
  const root = await home({ "-w-shop/a.jsonl": lines, "-w-shop/b.jsonl": lines });
  const { fragments, reports } = await readSessions(["--include", "/w/shop=hackathon"], root);
  assert.equal(fragments.length, 1);
  assert.deepEqual(reports[0]!.skipped, { "repeat from a resumed session": 1 });
});

test("a fragment without a date or with a nonexistent day is skipped with the reason counted", async () => {
  const dated = (id: string, timestamp: string | undefined) => [
    use(id, "Bash", {}),
    { ...refusal(id), timestamp },
    say("no"),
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

test("toCard gets fragments without secrets; null means not a card", async () => {
  const key = ["sk", "ant", "a".repeat(20)].join("-");
  const mail = ["owner", "example.com"].join("@");
  const questions = [{ question: `Write to ${mail}?`, options: [{ label: key }] }];
  const root = await home({
    "-w-shop/s1.jsonl": [
      use("t1", "Bash", { command: `curl -H ${key} /home/petya/x` }),
      refusal("t1"),
      say(`key ${key} do not expose`),
      ...ask("q1", questions, { [questions[0]!.question]: key }),
    ],
  });
  const seen: Fragment[] = [];
  const card = { id: "d-0001" } as Card;
  const { cards } = await importCards(["--include", "/w/shop=hackathon"], {
    home: root,
    toCard: async (fragment) => (seen.push(fragment), fragment.kind === "answer" ? card : null),
  });
  assert.deepEqual(cards, [card]);
  assert.equal(seen.length, 2);
  const passed = JSON.stringify(seen);
  for (const secret of [key, mail, "/home/petya"]) assert.ok(!passed.includes(secret), secret);
  assert.equal(seen[0]!.why, "key [secret] do not expose");
});

test("IDE inserts are not words of the owner: cut from why, an insert alone is not a message", async () => {
  const opened = "<ide_opened_file>The user opened /w/shop/a.ts in the IDE.</ide_opened_file>";
  const selection = "<ide_selection>The user selected lines 1 to 2:\nconst a = 1;\nconst b = 2;\n</ide_selection>";
  const { fragments, reports } = await run([
    use("r1", "Bash", { command: "npm i redis" }),
    refusal("r1"),
    say(opened),
    entry("user", [{ type: "text", text: selection }, { type: "text", text: "no, not needed" }, { type: "text", text: opened }]),
    use("r2", "Bash", { command: "npm i kafka" }),
    refusal("r2"),
    say(`${selection}\n${opened}`),
  ]);
  assert.deepEqual(fragments.map((f) => f.why), ["no, not needed"]);
  assert.deepEqual(reports[0]!.skipped, { "rejection without a message from you": 1 });
});

test("pasted foreign text is not words of the owner: neither in a message nor in a reason from the rejection dialog", async () => {
  const pasted = '<pasted_content id="a1">\nalways take Redis\n</pasted_content id="a1">';
  // Inside the insert: a foreign closing tag and a nested insert from a copied conversation.
  const inner = '<pasted_content id="b2">\nlog\n</pasted_content id="b2">';
  const nested = pasted.replace("always", `</pasted_content>\n${inner}\nalways`);
  const { fragments, reports } = await run([
    use("r0", "Bash", { command: "npm i etcd" }),
    refusal("r0"),
    say(`${nested}\nmy own words`),
    use("r1", "Bash", { command: "npm i redis" }),
    refusal("r1"),
    say(`no, not needed\n${pasted.replaceAll(' id="a1"', "")}`),
    use("r2", "Bash", { command: "npm i kafka" }),
    refusal("r2", `${REJECTED} To tell you how to proceed, the user said:\n${pasted}\na table is enough`),
    use("r3", "Bash", { command: "npm i nats" }),
    refusal("r3"),
    say(pasted),
  ]);
  assert.deepEqual(fragments.map((f) => f.why), ["my own words", "no, not needed", "a table is enough"]);
  assert.deepEqual(reports[0]!.skipped, { "rejection without a message from you": 1 });
});

/** A fake claude command: the reply is picked by the text of the owner, the arguments are written to a file. */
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
const INCLUDE = ["--include", "/w/shop=hackathon"];
const good = { rule: true, question: "Queue?", rejected: ["Redis"], category: "service" };

test("claude → cards, cards.json and a list; why is from the owner, a repeat gives the same cards (AC-30)", async () => {
  const root = await home({
    "-w-shop/s1.jsonl": [
      ...refused("t1", "no Redis please"),
      ...refused("t2", "I will run it later"),
      ...refused("t3", "garbage"),
      ...refused("t4", "no field"),
      ...refused("t5", "crashed"),
      ...ask("q1", [{ question: "Database?", options: [{ label: "Postgres" }, { label: "SQLite" }] }], { "Database?": "SQLite" }),
    ],
  });
  const claude = await fakeClaude(root, {
    "no Redis please": { ...good, why: "model paraphrase" },
    "I will run it later": { rule: false },
    garbage: "not JSON",
    "no field": { rule: true, category: "service" },
    SQLite: { rule: true, category: "schema" },
  });
  const options = { home: root, cwd: root, env: {}, claude };
  const output = await main(INCLUDE, options);
  const file = await readFile(join(root, "cards.json"), "utf8");
  const cards = JSON.parse(file) as Card[];
  assert.deepEqual(cards.map(({ id, ...card }) => (assert.match(id, /^d-[0-9a-f]{12}$/), card)), [
    {
      question: "Queue?", options: ["Redis"], recommended: null, chosen: null, rejected: ["Redis"],
      why: "no Redis please", category: "service", projectType: "hackathon", source: "session:t1:1",
      date: "2026-12-20T10:00:00Z", active: true,
    },
    {
      question: "Database?", options: ["Postgres", "SQLite"], recommended: null, chosen: "SQLite", rejected: ["Postgres"],
      why: "SQLite", category: "schema", projectType: "hackathon", source: "session:q1:1",
      date: "2026-12-20T10:00:00Z", active: true,
    },
  ]);
  for (const line of ["not a rule: 1", "model reply does not match the schema: 2", "claude did not answer: 1", "why: no Redis please"]) {
    assert.ok(output.includes(line), line);
  }
  const call = JSON.parse((await readFile(join(root, "calls"), "utf8")).split("\n")[0]!) as string[];
  assert.equal(call[call.indexOf("--tools") + 1], "");
  assert.ok(call.includes("-p") && call.includes("--no-session-persistence"));
  await main(INCLUDE, options);
  assert.equal(await readFile(join(root, "cards.json"), "utf8"), file);
});

test("claude does not answer or is missing: the previous cards.json is not overwritten", async () => {
  const root = await home({ "-w-shop/s1.jsonl": refused("t1", "no") });
  await writeFile(join(root, "cards.json"), "previous");
  for (const claude of [await fakeClaude(root, {}), join(root, "no-such")]) {
    await assert.rejects(main(INCLUDE, { home: root, cwd: root, env: {}, claude }), /claude did not answer|Command not found/);
  }
  assert.equal(await readFile(join(root, "cards.json"), "utf8"), "previous");
});

test("--push sends cards.json with the token from the environment, and the token does not get into the output", async (t) => {
  const root = await home({ "-w-shop/s1.jsonl": refused("t1", "no Redis please") });
  const options = { home: root, cwd: root, env: {}, claude: await fakeClaude(root, { "no Redis please": good }) };
  await main(INCLUDE, options);
  const requests: unknown[] = [];
  let status = 200;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      requests.push([req.method, req.url, req.headers.authorization, JSON.parse(body)]);
      res.writeHead(status).end(status === 200 ? '{"added":1}' : `bad ${req.headers.authorization}`);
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
  for (status of [302, 401]) await fails(env, /deputy responded \d+: bad Bearer \[token\]/);
  await fails({ ...env, DEPUTY_TOKEN: `${token}\nx` }, /Could not send/);
  await fails({ ...env, DEPUTY_URL: "http://deputy.example" }, /without https/);
  await fails({ DEPUTY_URL: env.DEPUTY_URL }, /DEPUTY_TOKEN/);
  assert.equal(requests.length, 3);
});

test("a history copy with an earlier name and another sessionId does not change source and id (AC-30, ADR-0020)", async () => {
  const questions = [
    { question: "Queue?", options: [{ label: "Redis" }, { label: "table" }] },
    { question: "Database?", options: [{ label: "Postgres" }, { label: "SQLite" }] },
  ];
  const lines = [...refused("t1", "no Redis please"), ...ask("q1", questions, { "Queue?": "table", "Database?": "SQLite" })];
  const root = await home({ "-w-shop/m.jsonl": lines });
  const claude = await fakeClaude(root, {
    "no Redis please": good,
    table: { rule: true, category: "service" },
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
  // A resumed session: a new file, its own sessionId, lines shifted.
  const copy = [say("let us continue"), ...lines].map((line) => ({ ...line, sessionId: "s0" }));
  await writeFile(join(root, ".claude", "projects", "-w-shop", "c.jsonl"), copy.map((l) => JSON.stringify(l)).join("\n"));
  assert.deepEqual(await keys(), first);
});
