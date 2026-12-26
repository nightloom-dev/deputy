// Пробник для проверки №1 (SPEC §13): defer на первом `npm i` и продолжение той же сессии. Шаги — в README.md.
import { appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { HookCallback, Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

const TASK = "добавь Redis";
const USAGE = 'node defer.ts start | node defer.ts resume <session> <toolUseId> allow|deny "причина"';

export type Command =
  | { mode: "start" }
  | { mode: "resume"; sessionId: string; toolUseId: string; decision: "allow" | "deny"; reason: string };

export function parseArgs(args: string[]): Command {
  const [mode, sessionId, toolUseId, decision, reason, ...extra] = args;
  if (mode === "start" && args.length === 1) return { mode };
  if (mode === "resume" && sessionId && toolUseId && (decision === "allow" || decision === "deny") && reason && !extra.length)
    return { mode, sessionId, toolUseId, decision, reason };
  throw new Error(`Запуск: ${USAGE}`);
}

/** `npm i X` с именем пакета в любой части составной команды; `npm install` и `npm ci` без имени — нет. */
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
      print(`хук: отложенный вызов ${input.tool_use_id} получил ${command.decision}`);
      return answer(command.decision, command.reason);
    }
    const bash = (input.tool_input as { command?: unknown } | null)?.command;
    if (deferred || input.tool_name !== "Bash" || typeof bash !== "string" || !addsPackage(bash)) return {};
    deferred = true;
    print(`хук: defer на ${input.tool_use_id}: ${bash}`);
    return answer("defer");
  };
}

/** При продолжении режим разрешений не восстанавливается, поэтому оба запуска берут одни параметры (SPEC §6). */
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

/** Пустой ввод: с текстом Claude ответил бы на него, а отложенный вызов не выполнил. */
async function* noPrompt(): AsyncGenerator<SDKUserMessage> {}

const scrub = (text: string) => text.replace(/sk-[\w-]{8,}/g, "[ключ]");

/** Что сделал Claude: его текст, вызовы инструментов и их результаты. */
function describe(message: SDKMessage): string[] {
  if (message.type !== "assistant" && message.type !== "user") return [];
  const { content } = message.message;
  if (typeof content === "string") return [];
  return content.flatMap((block) => {
    if (block.type === "text" && message.type === "assistant") return [`Claude: ${block.text}`];
    if (block.type === "tool_use") return [`вызов ${block.name} ${block.id}: ${JSON.stringify(block.input)}`];
    if (block.type !== "tool_result") return [];
    const result = typeof block.content === "string" ? block.content : JSON.stringify(block.content ?? "");
    return [`результат ${block.tool_use_id}${block.is_error ? " (ошибка)" : ""}: ${result.slice(0, 500)}`];
  });
}

type Deps = {
  query: (params: { prompt: string | AsyncIterable<SDKUserMessage>; options: Options }) => AsyncIterable<SDKMessage>;
  print: (line: string) => void;
  logPath: string;
};

/** Код выхода: 0 — пауза получена (start) или отложенный вызов дошёл до хука (resume). */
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
    print(`итог: ${message.subtype}, terminal_reason: ${message.terminal_reason ?? "нет"}`);
    print(`расход: $${message.total_cost_usd}, ходов: ${message.num_turns}`);
    if (command.mode === "resume") {
      code = answered && message.subtype === "success" ? 0 : 1;
      if (!answered) print(`Отложенный вызов ${command.toolUseId} до хука не дошёл: сессия не продолжилась с паузы.`);
      continue;
    }
    const pause = message.subtype === "success" ? message.deferred_tool_use : undefined;
    if (!pause) {
      print("Паузы не было: Claude закончил без отложенного `npm i`.");
      continue;
    }
    code = 0;
    print(`toolUseId: ${pause.id}`);
    for (const decision of ["allow", "deny"])
      print(`node ${fileURLToPath(import.meta.url)} resume ${message.session_id} ${pause.id} ${decision} "ответ ${decision}"`);
  }
  print(`сообщения SDK: ${deps.logPath}`);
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
