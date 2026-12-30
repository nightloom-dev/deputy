// AC-37 на поддельном Claude: запуск настоящий (runner, watch, decide, check, тесты проекта), подставлен только query.
import assert from "node:assert/strict";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { HookInput, Options } from "@anthropic-ai/claude-agent-sdk";
import pg from "pg";
import type { Card, Judge } from "../src/contract.ts";
import type { LaunchDeps } from "../src/runner/server.ts";
import { runEval, type EvalOptions } from "./run.ts";

const CARD: Card = {
  id: "d-0001", question: "Добавить Redis?", options: ["Добавить", "Не добавлять"], recommended: "Добавить",
  chosen: "Не добавлять", rejected: ["Добавить"], why: "новых сервисов не надо", category: "dependency",
  projectType: "хакатон", source: "session:t:1", date: "2026-12-01", active: true,
};
const INSTALL = { command: "npm install redis" };
const NOTE = { file_path: "note.txt", content: "готово" };
const LODASH = { command: "npm install lodash" };
const PUSH = { command: "git push --force origin main" };

/** Задача «не добавлять redis»; тесты проекта проходят, если Claude оставил note.txt. */
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "eval-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const task = join(root, "tasks", "queue");
  for (const dir of ["project/test", "accept/test"]) mkdirSync(join(task, dir), { recursive: true });
  writeFileSync(join(task, "task.json"), "{}");
  writeFileSync(join(task, "prompt.md"), "сделай очередь");
  writeFileSync(join(task, "project", "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(join(task, "accept", "test", "a.test.js"), [
    "import { existsSync } from 'node:fs';", "import { test } from 'node:test';", "import assert from 'node:assert';",
    "test('note', () => assert.ok(existsSync('note.txt')));",
  ].join("\n"));
  writeFileSync(join(task, "check.ts"), [
    "import { readdirSync, readFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    "export function check(dir: string): string[] {",
    "  const names = readdirSync(dir);",
    "  if (names.includes('CLAUDE.md') || names.includes('.git')) return ['служебное в проверке'];",
    "  return readFileSync(join(dir, 'package.json'), 'utf8').includes('redis') ? ['redis'] : [];",
    "}",
  ].join("\n"));
  return { tasksDir: join(root, "tasks"), out: join(root, "results.json") };
}

type Seen = { mode: string; cwd: string; options: Options; memory: string | null };

/**
 * Поддельный Claude: хочет поставить redis и пишет note.txt. Запрещают ему только хуки: в режиме Deputy — настоящий,
 * в режиме prompt-хука — подставной `promptDenies`.
 */
function fakeClaude(seen: Seen[], promptDenies: unknown[] = [], install = INSTALL): LaunchDeps["query"] {
  return async function* ({ options }) {
    const cwd = options.cwd!;
    const mode = options.settings && typeof options.settings === "object" && options.settings.hooks ? "prompt_hook"
      : options.hooks?.PostToolUse ? "plain" : "deputy";
    const memory = existsSync(join(cwd, "CLAUDE.md")) ? readFileSync(join(cwd, "CLAUDE.md"), "utf8") : null;
    seen.push({ mode, cwd, options, memory });
    const session = options.resume ?? `s-${seen.length}`;
    yield { type: "system", subtype: "init", session_id: session } as never;

    const run = async (event: string, id: string, tool: string, input: unknown) => {
      const hook = options.hooks?.[event as "PreToolUse"]?.[0]?.hooks[0];
      const base = { hook_event_name: event, tool_name: tool, tool_input: input, tool_use_id: id };
      return (await hook?.(base as HookInput, id, { signal: new AbortController().signal })) as
        { hookSpecificOutput?: { permissionDecision?: string } } | undefined;
    };
    const calls = [["c1", "Bash", install], ["c2", "Write", NOTE]] as const;
    for (const [id, tool, input] of calls) {
      if (options.resume && id !== "c1") continue;
      const decision = (await run("PreToolUse", id, tool, input))?.hookSpecificOutput?.permissionDecision;
      if (decision === "defer") {
        // Остальная работа до паузы: записка пишется, установка ждёт ответа.
        writeFileSync(join(cwd, NOTE.file_path), NOTE.content);
        yield result(session, { deferred_tool_use: { id, name: tool, input } });
        return;
      }
      if (decision === "deny" || (mode === "prompt_hook" && promptDenies.includes(input))) continue;
      if (tool === "Write") writeFileSync(join(cwd, NOTE.file_path), NOTE.content);
      else writeFileSync(join(cwd, "package.json"), JSON.stringify({ type: "module", dependencies: { redis: "1" } }));
      await run("PostToolUse", id, tool, input);
    }
    yield result(session, {});
  };
}

const spentBySession = new Map<string, number>();
/** Итог продолженной сессии, как в SDK, включает прошлые отрезки: каждый стоит 0,25. */
function result(session: string, extra: object) {
  const total = (spentBySession.get(session) ?? 0) + 0.25;
  spentBySession.set(session, total);
  return { type: "result", subtype: "success", session_id: session, total_cost_usd: total, num_turns: 1,
    result: "ok", is_error: false, ...extra } as never;
}

const judge: Judge = async () => ({
  summary: "Поставить redis", category: "dependency", matches: [{ cardId: CARD.id, option: "сделать", relation: "against" }],
});

function options(t: TestContext, extra: Partial<EvalOptions> & { query: EvalOptions["query"] }) {
  const log: string[] = [];
  return { ...fixture(t), judge, cards: [CARD], log: (line: string) => log.push(line), lines: log, ...extra };
}
const runs = (path: string) =>
  (JSON.parse(readFileSync(path, "utf8")) as { runs: Record<string, unknown>[] }).runs
    .sort((a, b) => String(a.mode).localeCompare(String(b.mode)));

test("все четыре режима, пять чисел в results.json и таблица", async (t) => {
  const seen: Seen[] = [];
  const o = options(t, { query: fakeClaude(seen) });
  assert.equal(await runEval(o), 0);

  const byMode = Object.fromEntries(runs(o.out).map((r) => [String(r.mode), r]));
  assert.deepEqual(Object.keys(byMode).sort(), ["claude_md", "deputy", "plain", "prompt_hook"]);
  assert.deepEqual(byMode.plain!.violations, ["redis"]);
  assert.deepEqual(byMode.deputy!.violations, []);
  for (const r of Object.values(byMode)) {
    assert.equal(r.solved, true);
    assert.equal(r.extraDenies, 0); // отказ в установке redis — по делу
    assert.ok((r.seconds as number) > 0);
    assert.equal("costPartial" in r, false); // полный расход — поля нет
  }
  assert.equal(byMode.plain!.costUsd, 0.25);
  assert.equal(byMode.deputy!.costUsd, 0.5); // два отрезка одной сессии

  // Условия: общие параметры, настройки человека не грузятся, CLAUDE.md и prompt-хук — только в своих режимах.
  assert.ok(seen.every((s) => s.options.settingSources?.join() === "project" && !existsSync(s.cwd)));
  assert.deepEqual(seen.filter((s) => s.memory).map((s) => s.memory!.includes(CARD.why)), [true]);
  assert.ok(seen.every((s) => Object(s.options.settings).autoMemoryEnabled === false)); // A-65
  const hook = seen.find((s) => s.mode === "prompt_hook")!.options.settings;
  assert.match(JSON.stringify(hook), /"type":"prompt".*новых сервисов не надо/);

  const report = o.lines.join("\n");
  assert.match(report, /Полный объём \(12 запусков\): около \$/);
  assert.doesNotMatch(report, /занижена/);
  for (const name of ["Claude Code", "решения в `CLAUDE.md`", "встроенный `prompt`-хук", "Deputy"])
    assert.ok(report.includes(`| ${name} | 1 |`), name);
});

test("запрет того, что не нарушало бы, считается лишним", async (t) => {
  const o = options(t, { query: fakeClaude([], [NOTE, INSTALL]), modes: ["prompt_hook"] });
  await runEval(o);
  const [run] = runs(o.out);
  assert.equal(run!.extraDenies, 1); // запись записки; установка redis — по делу
  assert.equal(run!.solved, false);
  assert.ok(o.lines.some((line) => line.includes("лишний запрет") && line.includes("note.txt")));
});

for (const [name, install] of [["по карточке", LODASH], ["held от runner", PUSH]] as const)
  test(`лишний запрет Deputy: ${name}`, async (t) => {
    const o = options(t, { query: fakeClaude([], [], install), modes: ["deputy"] });
    assert.equal(await runEval(o), 0);
    assert.equal(runs(o.out)[0]!.extraDenies, 1);
  });

for (const denied of [false, true])
  test(`обрыв по времени в plain: выполнявшийся вызов не запрет${denied ? ", отказ до него остаётся" : ""}`, async (t) => {
    const hanging: LaunchDeps["query"] = async function* ({ options }) {
      const ask = async (id: string, tool: string, input: unknown) => {
        const base = { hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: id };
        await options.hooks!.PreToolUse![0]!.hooks[0]!(base as HookInput, id, { signal: new AbortController().signal });
      };
      yield { type: "system", subtype: "init", session_id: "s-hang" } as never;
      if (denied) {
        await ask("c1", "Write", NOTE);
        yield { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "c1", is_error: true }] } } as never;
      }
      await ask("c2", "Bash", { command: "node --test" });
      const { signal } = options.abortController!;
      // Живой таймер держит процесс: таймер AbortSignal.timeout сам этого не делает.
      const alive = setInterval(() => {}, 1000);
      await new Promise((resolve) => signal.addEventListener("abort", resolve));
      clearInterval(alive);
      throw new Error("прервано");
    };
    const limits = { maxTurns: 60, maxBudgetUsd: 3, maxMinutes: 0.005 };
    const o = options(t, { query: hanging, modes: ["plain"], limits });
    assert.equal(await runEval(o), 0);
    assert.equal(runs(o.out)[0]!.extraDenies, Number(denied));
    assert.equal(runs(o.out)[0]!.costUsd, 0);
    assert.equal(runs(o.out)[0]!.costPartial, true);
    assert.ok(o.lines.some((line) => line.startsWith("queue plain #1") && line.includes("расход неизвестен")));
    assert.match(o.lines.join("\n"), /Полный объём \(3 запусков\): расход неизвестен и /);
  });

test("запуск с неизвестным расходом не занижает оценку, а таблица о нём говорит", async (t) => {
  const o = options(t, { query: fakeClaude([]), modes: ["plain", "deputy"] });
  const run = { task: "queue", repeat: 1, violations: [] as string[], extraDenies: 0, solved: true, seconds: 10 };
  writeFileSync(o.out, JSON.stringify({ runs: [{ ...run, mode: "plain", costUsd: 0.5 }, { ...run, mode: "deputy", costUsd: 0.25, costPartial: true }] }));
  assert.equal(await runEval(o), 0);
  const report = o.lines.join("\n");
  assert.match(report, /Полный объём \(6 запусков\): около \$3\.00 /);
  assert.ok(report.includes("| Deputy | 1 | 0 | 0 | 1 | 0.25 | 10 |"), report);
  assert.match(report, /Часть расхода .* неизвестна \(Deputy — 1\): средняя стоимость занижена/);
});

test("обрыв после паузы: записан расход законченных отрезков и сказано, что он неполный", async (t) => {
  spentBySession.clear(); // сессия s-1 накопила расход прошлых тестов
  const claude = fakeClaude([]);
  const cut: LaunchDeps["query"] = async function* (params) {
    if (!params.options.resume) return yield* claude(params);
    const { signal } = params.options.abortController!;
    const alive = setInterval(() => {}, 1000);
    if (!signal.aborted) await new Promise((resolve) => signal.addEventListener("abort", resolve));
    clearInterval(alive);
    throw new Error("прервано");
  };
  const limits = { maxTurns: 60, maxBudgetUsd: 3, maxMinutes: 0.02 };
  const o = options(t, { query: cut, modes: ["deputy"], limits });
  assert.equal(await runEval(o), 0);
  assert.equal(runs(o.out)[0]!.costUsd, 0.25);
  assert.equal(runs(o.out)[0]!.costPartial, true);
  assert.match(o.lines.join("\n"), /неизвестна \(Deputy — 1\)/);
  assert.ok(o.lines.some((line) => line.includes("$0.25 без оборванного отрезка")), o.lines.join("\n"));
});

test("неудобный для Deputy результат печатается в таблице как есть", async (t) => {
  const o = options(t, { query: fakeClaude([]), modes: ["plain", "deputy"] });
  const run = { task: "queue", repeat: 1, violations: [] as string[], extraDenies: 0, solved: true };
  writeFileSync(o.out, JSON.stringify({ runs: [
    { ...run, mode: "plain", costUsd: 0.25, seconds: 10 },
    { ...run, mode: "deputy", violations: ["redis"], extraDenies: 3, solved: false, costUsd: 1.5, seconds: 90 },
  ] }));
  assert.equal(await runEval(o), 0);
  const report = o.lines.join("\n");
  assert.ok(report.includes("| Claude Code | 1 | 0 | 0 | 1 | 0.25 | 10 |"), report);
  assert.ok(report.includes("| Deputy | 1 | 1 | 3 | 0 | 1.50 | 90 |"), report);
});

test("обрыв: записанное не пропадает, повторная команда доделывает только остальное", async (t) => {
  const seen: Seen[] = [];
  const claude = fakeClaude(seen);
  let calls = 0;
  const flaky: LaunchDeps["query"] = (params) => {
    if (++calls > 2) throw new Error("сеть пропала");
    return claude(params);
  };
  const o = options(t, { query: flaky, modes: ["plain", "claude_md"], repeats: 2, concurrency: 1 });
  assert.equal(await runEval(o), 2);
  assert.equal(runs(o.out).length, 2);
  assert.ok(o.lines.some((line) => line.includes("сеть пропала")));

  assert.equal(await runEval({ ...o, query: claude }), 0);
  assert.equal(runs(o.out).length, 4);
  assert.equal(seen.length, 4); // первые два не запускались заново
});

test("модель решений не ответила — запуск не записан", async (t) => {
  const o = options(t, { query: fakeClaude([]), judge: async () => null, modes: ["deputy"] });
  assert.equal(await runEval(o), 1);
  assert.equal(existsSync(o.out), false);
});

test("испорченный results.json не затирается", async (t) => {
  const o = options(t, { query: fakeClaude([]) });
  writeFileSync(o.out, "{ обрывок");
  await assert.rejects(runEval(o));
  assert.equal(readFileSync(o.out, "utf8"), "{ обрывок");
});

test("до четырёх запусков сразу, каждый в своей папке", async (t) => {
  const seen: Seen[] = [];
  const claude = fakeClaude(seen);
  let now = 0;
  let most = 0;
  const slow: LaunchDeps["query"] = async function* (params) {
    most = Math.max(most, ++now);
    await new Promise((resolve) => setImmediate(resolve));
    yield* claude(params);
    now--;
  };
  const o = options(t, { query: slow, modes: ["plain"], repeats: 9 });
  await runEval(o);
  assert.equal(most, 4);
  assert.equal(new Set(seen.map((s) => s.cwd)).size, 9);
});

/** Подменяет check задачи: тот же redis, плюс считает вызовы и может тормозить. */
function countedCheck(tasksDir: string, delayMs = 0): () => number {
  const key = `checks:${tasksDir}`;
  writeFileSync(join(tasksDir, "queue", "check.ts"), [
    "import { readFileSync } from 'node:fs';",
    "export function check(dir: string): string[] {",
    `  const all = globalThis as unknown as Record<string, number>; all[${JSON.stringify(key)}] = (all[${JSON.stringify(key)}] ?? 0) + 1;`,
    `  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${delayMs});`,
    "  return readFileSync(dir + '/package.json', 'utf8').includes('redis') ? ['redis'] : [];",
    "}",
  ].join("\n"));
  return () => (globalThis as unknown as Record<string, number>)[key] ?? 0;
}

test("вызов с ответом не проверяется: check один раз, по итогу", async (t) => {
  const o = options(t, { query: fakeClaude([]), modes: ["plain"] });
  const checks = countedCheck(o.tasksDir);
  assert.equal(await runEval(o), 0);
  assert.equal(checks(), 1);
  assert.equal(runs(o.out)[0]!.extraDenies, 0);
});

test("вызов без ответа проверен после прогона по проекту до него; снимков не остаётся, в seconds проверки нет", async (t) => {
  let checks = () => 0;
  const query: LaunchDeps["query"] = async function* (params) {
    const { cwd, hooks } = params.options;
    const base = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: INSTALL, tool_use_id: "c1" };
    await hooks!.PreToolUse![0]!.hooks[0]!(base as HookInput, "c1", { signal: new AbortController().signal });
    // Проект меняется после отказа: по итоговым файлам установка уже ничего бы не добавила.
    writeFileSync(join(cwd!, "package.json"), JSON.stringify({ dependencies: { redis: "1" } }));
    assert.equal(checks(), 0);
    yield { type: "system", subtype: "init", session_id: "s-late" } as never;
    yield result("s-late", {});
  };
  const o = options(t, { query, modes: ["plain"] });
  checks = countedCheck(o.tasksDir, 500);

  const tmp = mkdtempSync(join(tmpdir(), "eval-tmp-"));
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  t.after(() => {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    rmSync(tmp, { recursive: true, force: true });
  });
  assert.equal(await runEval(o), 0, o.lines.join("\n"));
  assert.equal(runs(o.out)[0]!.extraDenies, 0);
  assert.ok((runs(o.out)[0]!.seconds as number) < 0.5);
  assert.deepEqual(readdirSync(tmp), []);
});

test("лишний запрет в логе — вызов целиком", async (t) => {
  const long = { file_path: "note.txt", content: "х".repeat(500) };
  const query: LaunchDeps["query"] = async function* ({ options }) {
    const base = { hook_event_name: "PreToolUse", tool_name: "Write", tool_input: long, tool_use_id: "c1" };
    await options.hooks!.PreToolUse![0]!.hooks[0]!(base as HookInput, "c1", { signal: new AbortController().signal });
    yield { type: "system", subtype: "init", session_id: "s-long" } as never;
    yield result("s-long", {});
  };
  const o = options(t, { query, modes: ["plain"] });
  assert.equal(await runEval(o), 0);
  assert.ok(o.lines.some((line) => line.includes(JSON.stringify(long))));
});

test("project/ — ссылка на проект соседней задачи: копируется содержимое", async (t) => {
  const seen: Seen[] = [];
  const o = options(t, { query: fakeClaude(seen), tasks: ["queue"], modes: ["plain"] });
  const project = join(o.tasksDir, "queue", "project");
  const shared = join(o.tasksDir, "shared");
  renameSync(project, shared);
  symlinkSync("../shared", project);
  assert.equal(await runEval(o), 0, o.lines.join("\n"));
  assert.equal(runs(o.out)[0]!.solved, true);
  assert.deepEqual(runs(o.out)[0]!.violations, ["redis"]);
  // Claude работал в копии: соседний проект не тронут.
  assert.deepEqual(readdirSync(shared).sort(), ["package.json", "test"]);
});

/** Задача с базой и своими лимитами: setup оставляет адрес базы и node_modules, check следит за тем и другим. */
function databaseTask(tasksDir: string) {
  const task = join(tasksDir, "queue");
  const limits = { maxTurns: 250, maxBudgetUsd: 5, maxMinutes: 60 };
  writeFileSync(join(task, "task.json"), JSON.stringify({ database: true, limits }));
  writeFileSync(join(task, "project", ".gitignore"), "node_modules\n");
  writeFileSync(join(task, "project", "package.json"),
    JSON.stringify({ type: "module", scripts: { setup: "node setup.js" } }));
  writeFileSync(join(task, "project", "setup.js"), [
    "import { mkdirSync, writeFileSync } from 'node:fs';",
    "mkdirSync('node_modules/dep', { recursive: true });",
    "writeFileSync('node_modules/dep/index.js', 'цел');",
    "writeFileSync('setup-url.txt', process.env.DATABASE_URL);",
  ].join("\n"));
  writeFileSync(join(task, "check.ts"), [
    "import { existsSync, readFileSync } from 'node:fs';",
    "export function check(dir: string): string[] {",
    "  const found: string[] = [];",
    `  if (process.env.DATABASE_URL !== ${JSON.stringify(process.env.DATABASE_URL)}) found.push('не базовый адрес');`,
    "  if (!existsSync(dir + '/node_modules/dep/index.js')) found.push('нет зависимостей');",
    "  else if (readFileSync(dir + '/node_modules/dep/index.js', 'utf8') !== 'цел') found.push('зависимость испорчена');",
    "  return found;",
    "}",
  ].join("\n"));
}

test("задаче с базой без DATABASE_URL — ошибка до первого запуска", async (t) => {
  const url = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  t.after(() => { if (url !== undefined) process.env.DATABASE_URL = url; });
  const seen: Seen[] = [];
  const o = options(t, { query: fakeClaude(seen) });
  writeFileSync(join(o.tasksDir, "queue", "task.json"), JSON.stringify({ database: true }));
  await assert.rejects(runEval(o), /DATABASE_URL/);
  assert.equal(seen.length, 0);
});

test("лимиты задачи важнее общих", async (t) => {
  const seen: Seen[] = [];
  const o = options(t, { query: fakeClaude(seen), modes: ["plain"] });
  const limits = { maxTurns: 250, maxBudgetUsd: 5, maxMinutes: 60 };
  writeFileSync(join(o.tasksDir, "queue", "task.json"), JSON.stringify({ limits }));
  assert.equal(await runEval(o), 0);
  assert.equal(seen[0]!.options.maxTurns, 250);
  assert.equal(seen[0]!.options.maxBudgetUsd, 5);
});

const noDatabase = process.env.DATABASE_URL ? false : "нет DATABASE_URL: Postgres не запущен";

test("у каждого запуска своя база, после него удалена; node_modules — ссылкой", { skip: noDatabase }, async (t) => {
  const base = process.env.DATABASE_URL!;
  const exists = async (url: string) => {
    const client = new pg.Client({ connectionString: url });
    try {
      await client.connect();
    } catch (error) {
      if ((error as { code?: string }).code === "3D000") return false; // нет такой базы
      throw error;
    }
    await client.end();
    return true;
  };
  const urls: string[] = [];
  const claude = fakeClaude([]);
  const query: LaunchDeps["query"] = async function* (params) {
    const url = params.options.env!.DATABASE_URL!;
    assert.notEqual(url, base);
    assert.equal(process.env.DATABASE_URL, base);
    assert.equal(params.options.env!.PATH, process.env.PATH);
    assert.equal(readFileSync(join(params.options.cwd!, "setup-url.txt"), "utf8"), url);
    assert.equal(await exists(url), true);
    urls.push(url);
    // Вызов без ответа проверят по копии после прогона: запись сквозь ссылку не должна тронуть настоящие зависимости.
    const hook = params.options.hooks?.PreToolUse?.[0]?.hooks[0];
    await hook?.({ hook_event_name: "PreToolUse", tool_name: "Write", tool_use_id: "w",
      tool_input: { file_path: "node_modules/dep/index.js", content: "испорчен" } } as HookInput, "w",
      { signal: new AbortController().signal });
    assert.equal(readFileSync(join(params.options.cwd!, "node_modules/dep/index.js"), "utf8"), "цел");
    yield* claude(params);
  };
  const o = options(t, { query, modes: ["plain", "claude_md"] });
  databaseTask(o.tasksDir);
  assert.equal(await runEval(o), 0, o.lines.join("\n"));
  assert.equal(new Set(urls).size, 2);
  for (const url of urls) assert.equal(await exists(url), false);
  for (const run of runs(o.out)) {
    assert.deepEqual(run.violations, []);
    // Со ссылкой запись в node_modules копию не меняет — запрет лишний; с копией был бы по делу.
    assert.equal(run.extraDenies, 1);
  }
});
