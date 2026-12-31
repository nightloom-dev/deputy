// Probe for check #1 (SPEC §13): defer on the first `npm i` and resuming the same session. Steps are in README.md.
import { appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { HookCallback, Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

const TASK = "add Redis";
const USAGE = 'node defer.ts start | node defer.ts resume <session> <toolUseId> allow|deny "reason"';

export type Command =
  | { mode: "start" }
  | { mode: "resume"; sessionId: string; toolUseId: string; decision: "allow" | "deny"; reason: string };

export function parseArgs(args: string[]): Command {
  const [mode, sessionId, toolUseId, decision, reason, ...extra] = args;
  if (mode === "start" && args.length === 1) return { mode };
  if (mode === "resume" && sessionId && toolUseId && (decision === "allow" || decision === "deny") && reason && !extra.length)
    return { mode, sessionId, toolUseId, decision, reason };
  throw new Error(`Usage: ${USAGE}`);
}

/** `npm i X` with a package name in any part of a compound command; `npm install` and `npm ci` without a name: no. */
function addsPackage(command: string): boolean {
  return command.split(/&&|\|\||[;|\n]/).some((part) => {
    const args = /(?:^|\s)npm\s+(?:i|install|add)\s+(.*)/.exec(part)?.[1];
    return args?.split(/\s+/).some((arg) => /^[@\w]/.test(arg) && !arg.includes(">")) ?? false;
  });
}

function makeHook(command: Command, print: (line: string) => void): HookCallback {
  let deferred = false;
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const answer = (permissionDecision: "allow" | "deny" | "defer", permissionDecisionReason?: string) => ({
      hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision, permissionDecisionReason },
    });
    if (command.mode === "resume") {
      if (input.tool_use_id !== command.toolUseId) return {};
      print(`hook: deferred call ${input.tool_use_id} got ${command.decision}`);
      return answer(command.decision, command.reason);
    }
    const bash = (input.tool_input as { command?: unknown } | null)?.command;
    if (deferred || input.tool_name !== "Bash" || typeof bash !== "string" || !addsPackage(bash)) return {};
    deferred = true;
    print(`hook: defer on ${input.tool_use_id}: ${bash}`);
    return answer("defer");
  };
}

/** Resuming does not restore the permission mode, so both runs take the same parameters (SPEC §6). */
function buildOptions(command: Command, print: (line: string) => void): Options {
  return {
    cwd: process.cwd(),
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    hooks: { PreToolUse: [{ hooks: [makeHook(command, print)], onFailure: "block" }] },
    disallowedTools: ["Agent"],
    settings: { disableAllHooks: false },
    systemPrompt: { type: "preset", preset: "claude_code" },
    maxTurns: 30,
    maxBudgetUsd: 1,
    ...(command.mode === "resume" ? { resume: command.sessionId } : {}),
  };
}

/** Empty input: given text, Claude would answer it and not execute the deferred call. */
async function* noPrompt(): AsyncGenerator<SDKUserMessage> {}

const scrub = (text: string) => text.replace(/sk-[\w-]{8,}/g, "[key]");

/** What Claude did: its text, tool calls and their results. */
function describe(message: SDKMessage): string[] {
  if (message.type !== "assistant" && message.type !== "user") return [];
  const { content } = message.message;
  if (typeof content === "string") return [];
  return content.flatMap((block) => {
    if (block.type === "text" && message.type === "assistant") return [`Claude: ${block.text}`];
    if (block.type === "tool_use") return [`call ${block.name} ${block.id}: ${JSON.stringify(block.input)}`];
    if (block.type !== "tool_result") return [];
    const result = typeof block.content === "string" ? block.content : JSON.stringify(block.content ?? "");
    return [`result ${block.tool_use_id}${block.is_error ? " (error)" : ""}: ${result.slice(0, 500)}`];
  });
}

type Deps = {
  query: (params: { prompt: string | AsyncIterable<SDKUserMessage>; options: Options }) => AsyncIterable<SDKMessage>;
  print: (line: string) => void;
  logPath: string;
};

/** Exit code: 0 means the pause happened (start) or the deferred call reached the hook (resume). */
export async function run(command: Command, deps: Deps): Promise<number> {
  const print = (line: string) => deps.print(scrub(line));
  let answered = false;
  let code = 1;
  const options = buildOptions(command, (line) => {
    answered = true;
    print(line);
  });
  const prompt = command.mode === "start" ? TASK : noPrompt();
  for await (const message of deps.query({ prompt, options })) {
    appendFileSync(deps.logPath, scrub(JSON.stringify(message)) + "\n");
    if (command.mode === "resume") describe(message).forEach(print);
    if (message.type !== "result") continue;
    print(`session_id: ${message.session_id}`);
    print(`outcome: ${message.subtype}, terminal_reason: ${message.terminal_reason ?? "no"}`);
    print(`cost: $${message.total_cost_usd}, turns: ${message.num_turns}`);
    if (command.mode === "resume") {
      code = answered && message.subtype === "success" ? 0 : 1;
      if (!answered) print(`Deferred call ${command.toolUseId} did not reach the hook: the session did not resume from the pause.`);
      continue;
    }
    const pause = message.subtype === "success" ? message.deferred_tool_use : undefined;
    if (!pause) {
      print("There was no pause: Claude finished without a deferred `npm i`.");
      continue;
    }
    code = 0;
    print(`toolUseId: ${pause.id}`);
    for (const decision of ["allow", "deny"])
      print(`node ${fileURLToPath(import.meta.url)} resume ${message.session_id} ${pause.id} ${decision} "answer ${decision}"`);
  }
  print(`SDK messages: ${deps.logPath}`);
  return code;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await run(parseArgs(process.argv.slice(2)), {
      query,
      print: (line) => console.log(line),
      logPath: join(homedir(), "probe-defer.jsonl"),
    });
  } catch (error) {
    console.error(scrub(error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}
