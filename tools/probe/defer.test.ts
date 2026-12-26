import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { parseArgs, run, type Command } from "./defer.ts";

type Call = { id: string; name: string; input: Record<string, unknown> };

/** Поддельный query: прогоняет вызовы через PreToolUse-хук из options и на defer заканчивает ход. */
async function probe(t: TestContext, command: Command, calls: Call[]) {
  const dir = mkdtempSync(join(tmpdir(), "probe-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const logPath = join(dir, "log.jsonl");
  const lines: string[] = [];
  const decisions: Record<string, string | undefined> = {};
  let seen: { prompt: unknown[] | string; options: Options } | undefined;

  async function* fake({ prompt, options }: { prompt: string | AsyncIterable<SDKUserMessage>; options: Options }) {
    seen = { prompt: typeof prompt === "string" ? prompt : [], options };
    if (typeof prompt !== "string") for await (const item of prompt) (seen.prompt as unknown[]).push(item);
    const hook = options.hooks!.PreToolUse![0]!.hooks[0]!;
    let pause: Call | undefined;
    for (const call of calls) {
      yield { type: "assistant", message: { content: [{ type: "tool_use", ...call }] } } as unknown as SDKMessage;
      const output = await hook(
        { hook_event_name: "PreToolUse", tool_name: call.name, tool_input: call.input, tool_use_id: call.id } as never,
        call.id,
        { signal: new AbortController().signal },
      );
      const specific = "hookSpecificOutput" in output ? output.hookSpecificOutput : undefined;
      decisions[call.id] = specific && "permissionDecision" in specific ? specific.permissionDecision : undefined;
      if (decisions[call.id] === "defer") {
        pause = call;
        break;
      }
    }
    yield {
      type: "result", subtype: "success", session_id: "s-1", total_cost_usd: 0.12, num_turns: 3,
      terminal_reason: pause ? "tool_deferred" : "completed", deferred_tool_use: pause,
    } as unknown as SDKMessage;
  }

  const code = await run(command, { query: fake, print: (line) => lines.push(line), logPath });
  return { code, decisions, seen: seen!, output: lines.join("\n"), log: readFileSync(logPath, "utf8") };
}

const bash = (id: string, command: string): Call => ({ id, name: "Bash", input: { command } });

test("start: defer только на первом npm i с именем пакета", async (t) => {
  const { code, decisions, seen, output, log } = await probe(t, { mode: "start" }, [
    bash("t1", "npm ci && npm install 2>&1 | tail -5"),
    bash("t2", "npm install --no-audit"),
    { id: "t3", name: "Read", input: { file_path: "npm i redis" } },
    bash("t4", "cd app && npm i --save redis"),
  ]);
  assert.deepEqual(decisions, { t1: undefined, t2: undefined, t3: undefined, t4: "defer" });
  assert.equal(code, 0);
  assert.equal(seen.prompt, "добавь Redis");
  assert.equal(seen.options.permissionMode, "bypassPermissions");
  assert.equal(seen.options.resume, undefined);
  for (const part of ["session_id: s-1", "toolUseId: t4", "$0.12", "ходов: 3", "resume s-1 t4 deny"])
    assert.ok(output.includes(part), part);
  assert.equal(log.trim().split("\n").map((line) => JSON.parse(line).type).at(-1), "result");
});

test("start без npm i: паузы нет, код выхода 1", async (t) => {
  const { code, output } = await probe(t, { mode: "start" }, [bash("t1", "ls")]);
  assert.equal(code, 1);
  assert.match(output, /Паузы не было/);
});

test("resume: пустой ввод, режим заново, ответ только своему toolUseId", async (t) => {
  const command = parseArgs(["resume", "s-1", "t4", "deny", "без Redis"]);
  const { code, decisions, seen, output } = await probe(t, command, [bash("t4", "npm i redis"), bash("t5", "npm i ioredis")]);
  assert.deepEqual(decisions, { t4: "deny", t5: undefined });
  assert.equal(code, 0);
  assert.deepEqual(seen.prompt, []);
  assert.equal(seen.options.resume, "s-1");
  assert.equal(seen.options.permissionMode, "bypassPermissions");
  assert.equal(seen.options.allowDangerouslySkipPermissions, true);
  assert.match(output, /вызов Bash t5: \{"command":"npm i ioredis"\}/);
  assert.match(output, /расход: \$0\.12/);
});

test("resume: вызов до хука не дошёл — код выхода 1", async (t) => {
  const command = parseArgs(["resume", "s-1", "t4", "allow", "можно"]);
  const { code, output } = await probe(t, command, [bash("t9", "ls")]);
  assert.equal(code, 1);
  assert.match(output, /до хука не дошёл/);
});

test("ключи не попадают ни в вывод, ни в JSONL", async (t) => {
  const command = parseArgs(["resume", "s-1", "t4", "allow", "можно"]);
  const { output, log } = await probe(t, command, [bash("t4", "echo sk-ant-api03-abcdefgh")]);
  assert.ok(!output.includes("abcdefgh") && !log.includes("abcdefgh"));
});

test("разбор аргументов: лишнее и неполное отклоняется", () => {
  assert.deepEqual(parseArgs(["start"]), { mode: "start" });
  for (const args of [[], ["start", "x"], ["resume", "s", "t", "maybe", "r"], ["resume", "s", "t", "allow"], ["resume", "s", "t", "deny", "без", "Redis"]])
    assert.throws(() => parseArgs(args), /Запуск:/, args.join(" "));
});
