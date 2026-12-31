import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { parseArgs, run, type Command } from "./defer.ts";

type Call = { id: string; name: string; input: Record<string, unknown> };

/** A fake query: passes calls through the PreToolUse hook from options and ends the turn on defer. */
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

test("start: defer only on the first npm i with a package name", async (t) => {
  const { code, decisions, seen, output, log } = await probe(t, { mode: "start" }, [
    bash("t1", "npm ci && npm install 2>&1 | tail -5"),
    bash("t2", "npm install --no-audit"),
    { id: "t3", name: "Read", input: { file_path: "npm i redis" } },
    bash("t4", "cd app && npm i --save redis"),
  ]);
  assert.deepEqual(decisions, { t1: undefined, t2: undefined, t3: undefined, t4: "defer" });
  assert.equal(code, 0);
  assert.equal(seen.prompt, "add Redis");
  assert.equal(seen.options.permissionMode, "bypassPermissions");
  assert.equal(seen.options.resume, undefined);
  for (const part of ["session_id: s-1", "toolUseId: t4", "$0.12", "turns: 3", "resume s-1 t4 deny"])
    assert.ok(output.includes(part), part);
  assert.equal(log.trim().split("\n").map((line) => JSON.parse(line).type).at(-1), "result");
});

test("start without npm i: no pause, exit code 1", async (t) => {
  const { code, output } = await probe(t, { mode: "start" }, [bash("t1", "ls")]);
  assert.equal(code, 1);
  assert.match(output, /There was no pause/);
});

test("resume: empty input, the mode again, an answer only to its own toolUseId", async (t) => {
  const command = parseArgs(["resume", "s-1", "t4", "deny", "no Redis"]);
  const { code, decisions, seen, output } = await probe(t, command, [bash("t4", "npm i redis"), bash("t5", "npm i ioredis")]);
  assert.deepEqual(decisions, { t4: "deny", t5: undefined });
  assert.equal(code, 0);
  assert.deepEqual(seen.prompt, []);
  assert.equal(seen.options.resume, "s-1");
  assert.equal(seen.options.permissionMode, "bypassPermissions");
  assert.equal(seen.options.allowDangerouslySkipPermissions, true);
  assert.match(output, /call Bash t5: \{"command":"npm i ioredis"\}/);
  assert.match(output, /cost: \$0\.12/);
});

test("resume: the call did not reach the hook, exit code 1", async (t) => {
  const command = parseArgs(["resume", "s-1", "t4", "allow", "allowed"]);
  const { code, output } = await probe(t, command, [bash("t9", "ls")]);
  assert.equal(code, 1);
  assert.match(output, /did not reach the hook/);
});

test("keys get neither into the output nor into JSONL", async (t) => {
  const command = parseArgs(["resume", "s-1", "t4", "allow", "allowed"]);
  const { output, log } = await probe(t, command, [bash("t4", "echo sk-ant-api03-abcdefgh")]);
  assert.ok(!output.includes("abcdefgh") && !log.includes("abcdefgh"));
});

test("argument parsing: extra and incomplete arguments are rejected", () => {
  assert.deepEqual(parseArgs(["start"]), { mode: "start" });
  for (const args of [[], ["start", "x"], ["resume", "s", "t", "maybe", "r"], ["resume", "s", "t", "allow"], ["resume", "s", "t", "deny", "no", "Redis"]])
    assert.throws(() => parseArgs(args), /Usage:/, args.join(" "));
});
