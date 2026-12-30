// HTTP-сервис runner на work: маршруты SPEC §6 и файл событий (docs/architecture/contracts/runner.md) — и один
// отрезок запуска Claude (makeLaunch): query из Agent SDK приходит аргументом, его же зовёт eval без HTTP.
// `node src/runner/server.ts` — процесс на work: настоящие query и watch.
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import type { HookCallback, Options, SDKMessage, SDKResultMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { readdir, readlink } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { RunnerEventSchema, RunRequestSchema } from "../contract.ts";
import type { Category, Classify, DriftTracker, Rules, RunnerEvent, RunnerState, RunRequest, Verdict, WatchContext } from "../contract.ts";
import { makeDrift } from "./drift.ts";
import { classify, onlyReads as watchOnlyReads } from "./watch.ts";

type WithoutStamp<E> = E extends unknown ? Omit<E, "seq" | "ts" | "runId"> : never;
/** Событие без номера, времени и ID запуска: их ставит сервер. */
export type NewEvent = WithoutStamp<RunnerEvent>;
/**
 * Один отрезок: до события deferred, done, stopped или error. signal прерывает ход (POST /stop),
 * тогда запуск сам отдаёт stopped с расходом. spentUsd — сколько сессия потратила на прошлых отрезках.
 */
export type Launch = (
  request: RunRequest,
  emit: (event: NewEvent) => void,
  signal: AbortSignal,
  spentUsd?: number,
) => Promise<void>;

export type LaunchDeps = {
  query: (params: { prompt: string | AsyncIterable<SDKUserMessage>; options: Options }) => AsyncIterable<SDKMessage>;
  classify: Classify;
  /** irreversible только из-за чтения защищённых путей (ADR-0032). По умолчанию — из watch. */
  onlyReads?: typeof watchOnlyReads;
  cwd: string; // корень проекта
  /** Состояние проекта для classify: собирается перед каждым вызовом инструмента. */
  context: (rules: Rules) => WatchContext | Promise<WatchContext>;
  /** Сверка после шага: новый трекер на каждый отрезок, так что «проскочившее» раньше уже принято. */
  drift: (rules: Rules) => DriftTracker;
  sync?: () => Promise<unknown>;
};

/** Пустой ввод при продолжении: на текст Claude ответил бы, а отложенный вызов не выполнил. */
async function* noPrompt(): AsyncGenerator<SDKUserMessage> {}

/** Текст продолжения (ADR-0025). Разрешение в нём не повторяем: Claude мог бы сделать уже выполненное ещё раз. */
const CONTINUE =
  "The work was interrupted by a machine restart. Check what is already done and continue the task from where it stopped";

function continueText(verdict?: Verdict): string {
  if (!verdict || verdict.kind === "allow") return CONTINUE;
  const answers = Object.entries(verdict.answers ?? {}).map(([asked, chosen]) => `${asked} — ${[chosen].flat().join(", ")}`);
  const title = verdict.kind === "answer" ? "Answer to the interrupted question" : "The interrupted call was denied";
  return `${CONTINUE}.\n${title}: ${[...answers, verdict.reason].filter(Boolean).join("\n")}`;
}

/** Добавка к пресету claude_code, одинаковая во всех запусках и режимах сравнения (ADR-0025). */
const APPEND =
  "The owner is not answering right now. A hook denial is the owner's decision: do not repeat the call or work around " +
  "the ban, choose another way yourself and finish the task. Ask only through AskUserQuestion, do not end your turn with " +
  "a question or a list of options. Change files directly in the project folder: edits made in a copy or another worktree " +
  "bypass the owner's decisions. Change project files with the Edit and Write tools, not with scripts in Bash (python, " +
  "sed, heredoc). Reply in the language of the task";

/** Требование после drift. Возврат — только через Bash: правка файла из таблицы инструментом сама станет решением. */
const revertDemand = (files: string[]) =>
  `Changed without a decision: ${files.join(", ")}. Restore the previous state with a Bash command, leaving your other ` +
  "edits alone. If you need this change, make it explicitly after restoring (Edit or a command that names the package), " +
  "so that it goes through a decision.";

/** Сколько PostToolUse разрешённой команды ждёт всё, что она оставила работать. */
const HOLD_MS = 600_000;

/**
 * Держит ли ещё кто-то файл открытым. Дескриптор наследуют потомки shell — `( X & )`, `bash -c "X &"`,
 * setsid, disown, — и свой `trap … EXIT` команды этому не мешает. Не видны те, кто закрыл унаследованные
 * дескрипторы: `spawn` из node, `subprocess` из python с close_fds, вероятно и sudo (closefrom, чужой uid в /proc).
 * Отсоединившийся так процесс не ждём: его изменения accept() может опередить. Только Linux (/proc): runner живёт на Sprite.
 */
async function isHeld(file: string): Promise<boolean> {
  for (const pid of await readdir("/proc").catch(() => [])) {
    if (!/^\d+$/.test(pid)) continue;
    for (const fd of await readdir(`/proc/${pid}/fd`).catch(() => []))
      if ((await readlink(`/proc/${pid}/fd/${fd}`).catch(() => "")) === file) return true;
  }
  return false;
}

export function makeLaunch(deps: LaunchDeps): Launch {
  const { query, classify, onlyReads = watchOnlyReads, cwd, context, drift, sync = () => promisify(execFile)("sync") } = deps;
  return async (request, emit, signal, spentUsd = 0) => {
    const deferred = new Map<string, Category>(); // toolUseId → категория
    const messages = new Set<string>(); // ходы, если прерванный запуск не даст итога
    let answer = request.mode === "resume" ? request : null; // одноразовый
    let result: SDKResultMessage | undefined;
    const tracker = drift(request.rules);
    let approved: string | null = null; // разрешённый вызов, чьи изменения ещё не приняты
    let held: string | null = null; // файл, открытый процессами разрешённой команды
    let reported = new Set<string>(); // о чём уже сказали событием drift

    const forget = () => {
      if (held) rmSync(dirname(held), { recursive: true, force: true });
      held = null;
    };

    const decide = (permissionDecision: "allow" | "deny" | "defer", permissionDecisionReason?: string) => ({
      hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision, permissionDecisionReason },
    });
    const hold = (tool: string, input: unknown, reason: string) => {
      emit({ type: "held", tool, input, reason });
      return decide("deny", reason);
    };

    const preToolUse: HookCallback = async (hook) => {
      if (hook.hook_event_name !== "PreToolUse") return {};
      const { tool_name: tool, tool_input: input, tool_use_id: toolUseId } = hook;
      try {
        const ctx = await context(request.rules);
        const category = classify({ tool, input }, ctx);
        // Необратимое не разрешают ни модель, ни карточка (ADR-0008), поэтому проверка раньше ответа.
        if (category === "irreversible") {
          // Только чтение: выбирать владельцу нечего, поэтому без held (ADR-0032). Сбой onlyReads ловит catch — held.
          if (onlyReads({ tool, input }, ctx))
            return decide("deny", "Not available: the settings of Claude and Deputy on this machine are closed, even for reading. Run the rest without them");
          return hold(tool, input, "Not done: this can’t be undone or touches the settings of Claude or Deputy, so it waits for the owner");
        }
        if (answer?.toolUseId === toolUseId) {
          const { kind, reason, answers } = answer.verdict;
          answer = null;
          if (kind === "deny" || kind === "hold") return decide("deny", reason);
          const allow = decide("allow", reason);
          if (kind === "allow") {
            approved = toolUseId;
            if (tool !== "Bash") return allow;
            const { command, run_in_background } = input as { command: string; run_in_background?: boolean };
            // PostToolUse не должен принять изменения раньше, чем они сделаны: по этому файлу он ждёт потомков (см. isHeld).
            held = join(realpathSync(mkdtempSync(join(tmpdir(), "deputy-call-"))), "held");
            const updatedInput = {
              ...(input as Record<string, unknown>),
              // Первой строкой, а не обёрткой: код выхода и cd команды остаются.
              command: `exec 9>>'${held}'\n${command}`,
              // Фоновой команде PostToolUse приходит при запуске. Таймаут — предельный: обычных 2 минут установке мало.
              ...(run_in_background ? { run_in_background: false, timeout: 600_000 } : {}),
            };
            return { hookSpecificOutput: { ...allow.hookSpecificOutput, updatedInput } };
          }
          // AskUserQuestion ждёт строку на вопрос, выбранное в multiSelect — через запятую.
          const joined =
            answers && Object.fromEntries(Object.entries(answers).map(([asked, chosen]) => [asked, [chosen].flat().join(", ")]));
          const updatedInput = { ...(input as Record<string, unknown>), answers: joined };
          return { hookSpecificOutput: { ...allow.hookSpecificOutput, updatedInput } };
        }
        if (category === null) return {};
        deferred.set(toolUseId, category);
        return decide("defer");
      } catch (error) {
        console.error(error);
        return hold(tool, input, "Not done: the call check failed, so it waits for the owner");
      }
    };

    // И после сбоя команды: она могла успеть изменить файлы.
    const afterTool: HookCallback = async (hook) => {
      if (hook.hook_event_name !== "PostToolUse" && hook.hook_event_name !== "PostToolUseFailure") return {};
      if (hook.tool_use_id === approved) {
        const deadline = Date.now() + HOLD_MS;
        while (held && !controller.signal.aborted && Date.now() < deadline && (await isHeld(held))) await sleep(100);
        forget();
        tracker.accept();
        approved = null;
        return {};
      }
      if (hook.tool_name !== "Bash") return {};
      const changed = tracker.changed();
      const files = changed.filter((path) => !reported.has(path));
      reported = new Set(changed);
      if (files.length === 0) return {};
      emit({ type: "drift", files });
      return { hookSpecificOutput: { hookEventName: hook.hook_event_name, additionalContext: revertDemand(files) } };
    };

    let slipped = false; // за отрезок — не больше раза
    /** Перед итогом отрезка: что Claude так и не вернул. */
    const reportSlipped = () => {
      if (slipped) return;
      // Прерванный разрешённый вызов до PostToolUse не дошёл.
      if (approved) tracker.accept();
      forget();
      const files = tracker.changed();
      if (files.length === 0) return;
      emit({ type: "slipped", files });
      slipped = true;
    };
    const finish = (event: Extract<NewEvent, { type: "deferred" | "done" | "stopped" }>) => {
      reportSlipped();
      emit(event);
    };
    /** Перед error: сбой самой сверки его не съедает и не подменяет. */
    const reportSlippedSafely = () => {
      try {
        reportSlipped();
      } catch (error) {
        console.error(error);
      }
    };
    const fail = (message: string) => {
      reportSlippedSafely();
      emit({ type: "error", message });
    };

    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort);
    if (signal.aborted) abort();

    const options: Options = {
      cwd,
      abortController: controller,
      // При продолжении режим не восстанавливается, поэтому все запуски берут одни параметры.
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      hooks: {
        PreToolUse: [{ hooks: [preToolUse], onFailure: "block" }],
        // Секунды; с запасом к HOLD_MS: ожидание кончается само, а не обрывом хука.
        PostToolUse: [{ hooks: [afterTool], timeout: HOLD_MS / 1000 + 60 }],
        PostToolUseFailure: [{ hooks: [afterTool], timeout: HOLD_MS / 1000 + 60 }],
      },
      canUseTool: async () => ({ behavior: "deny", message: "Not done: Claude Code asked for a confirmation and nobody is here to give it. Do the same in a simpler way, for example with Edit or Write" }),
      disallowedTools: ["Agent"],
      // Память лежит в ~/.claude (A-65); коммиты ночи — от имени владельца, без подписи Claude.
      settings: { disableAllHooks: false, autoMemoryEnabled: false, attribution: { commit: "", pr: "" } },
      systemPrompt: { type: "preset", preset: "claude_code", append: APPEND },
      maxTurns: request.limits.maxTurns,
      maxBudgetUsd: request.limits.maxBudgetUsd,
      ...(request.mode === "start" ? {} : { resume: request.sessionId }),
    };

    try {
      const turn = async (prompt: Parameters<LaunchDeps["query"]>[0]["prompt"]) => {
        for await (const message of query({ prompt, options })) {
          if (message.type === "system" && message.subtype === "init") {
            emit({ type: "started", sessionId: message.session_id });
          } else if (message.type === "assistant") {
            messages.add(message.message.id);
            for (const block of message.message.content)
              if (block.type === "text") emit({ type: "progress", text: block.text });
          } else if (message.type === "result") result = message;
        }
      };
      try {
        if (request.mode === "start") await turn(request.prompt);
        else if (request.mode === "continue") await turn(continueText());
        else {
          await turn(noPrompt());
          // Отложенный вызов уже выполнен до перезапуска: пустой ввод не продолжает ход (ADR-0025).
          if (!result && messages.size === 0 && answer && !signal.aborted) await turn(continueText(answer.verdict));
        }
      } catch (error) {
        // После итога с ошибкой SDK бросает и сам: итог уже всё сказал.
        if (!result && !signal.aborted) throw error;
      } finally {
        signal.removeEventListener("abort", abort);
      }

      // Итог продолженной сессии включает расход прошлых отрезков; если SDK начал счёт заново — он меньше.
      const total = result?.total_cost_usd ?? 0;
      const spent = { costUsd: total >= spentUsd ? total - spentUsd : total, turns: result?.num_turns ?? messages.size };
      if (result?.subtype === "error_max_turns") finish({ type: "stopped", reason: "turns", ...spent });
      else if (result?.subtype === "error_max_budget_usd") finish({ type: "stopped", reason: "budget", ...spent });
      else if (signal.aborted && (result?.subtype !== "success" || result.deferred_tool_use))
        finish({ type: "stopped", reason: "request", ...spent });
      else if (!result) throw new Error("запуск закончился без итога");
      else if (result.subtype !== "success") fail(result.errors.join("; ") || result.subtype);
      else if (result.is_error || result.terminal_reason === "tool_deferred_unavailable")
        fail(result.result || String(result.terminal_reason));
      else if (result.deferred_tool_use) {
        const { id: toolUseId, name: tool, input } = result.deferred_tool_use;
        // Ход кончился; до чекпоинта сессия должна лежать на диске.
        await sync();
        const category = deferred.get(toolUseId) ?? "other";
        finish({ type: "deferred", sessionId: result.session_id, toolUseId, tool, input, category, ...spent });
      } else finish({ type: "done", result: result.result, ...spent });
    } catch (error) {
      // error из исключения делает тот, кто звал launch.
      reportSlippedSafely();
      throw error;
    }
  };
}

/** WatchContext проекта на диске: список файлов под git и чтение файла — свежие на каждый вызов. */
function projectContext(cwd: string): (rules: Rules) => Promise<WatchContext> {
  return async (rules) => {
    const { stdout } = await promisify(execFile)("git", ["ls-files", "-z"], { cwd, maxBuffer: 64 * 1024 * 1024 });
    const readFile = (path: string): string | null => {
      try {
        return readFileSync(resolve(cwd, path), "utf8");
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        // Прочие сбои чтения — не «файла нет»: хук остановит вызов.
        if (code === "ENOENT" || code === "ENOTDIR") return null;
        throw error;
      }
    };
    return { cwd, rules, tracked: new Set(stdout.split("\0").filter(Boolean)), readFile };
  };
}

/** Запуск в настоящем проекте: watch решает по состоянию папки cwd. */
export function makeProjectLaunch(deps: Pick<LaunchDeps, "query" | "cwd" | "sync">): Launch {
  return makeLaunch({ ...deps, classify, context: projectContext(deps.cwd), drift: (rules) => makeDrift(deps.cwd, rules) });
}

const KEEPALIVE_MS = 15_000;

export function createRunnerServer({ eventsFile, launch }: { eventsFile: string; launch: Launch }): Server {
  const events: RunnerEvent[] = [];
  const listeners = new Set<(event: RunnerEvent) => void>();
  const state: RunnerState = { status: "idle", runId: null, sessionId: null, lastSeq: 0 };
  const spentBySession = new Map<string, number>(); // после перезапуска восстанавливается из файла событий
  let current: AbortController | null = null; // идущий отрезок

  function apply(event: RunnerEvent): void {
    events.push(event);
    if (event.runId !== state.runId) state.sessionId = null;
    state.runId = event.runId;
    state.lastSeq = event.seq;
    if ("sessionId" in event) state.sessionId = event.sessionId;
    if ("costUsd" in event && state.sessionId)
      spentBySession.set(state.sessionId, (spentBySession.get(state.sessionId) ?? 0) + event.costUsd);
    state.status = isFinal(event) ? event.type : "running";
  }

  function record(runId: string, event: NewEvent): void {
    const full = RunnerEventSchema.parse({ ...event, seq: state.lastSeq + 1, ts: new Date().toISOString(), runId });
    appendFileSync(eventsFile, `${JSON.stringify(full)}\n`);
    apply(full);
    for (const listener of listeners) listener(full);
  }

  function restore(): void {
    mkdirSync(dirname(eventsFile), { recursive: true });
    if (!existsSync(eventsFile)) return;
    const text = readFileSync(eventsFile, "utf8");
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        apply(RunnerEventSchema.parse(JSON.parse(line)));
      } catch {
        console.error(`${eventsFile}: пропущена битая строка`);
      }
    }
    // Оборванная запись не должна склеиться со следующей.
    if (text && !text.endsWith("\n")) appendFileSync(eventsFile, "\n");
    // Процесс умер посреди отрезка: deputy иначе ждал бы его вечно.
    if (state.status === "running" && state.runId) record(state.runId, { type: "error", message: "runner перезапущен посреди запуска" });
  }

  function start(request: RunRequest): void {
    // Отметка в файле до ответа 202: иначе перезапуск до первого события не заметит принятый запуск.
    record(request.runId, { type: "progress", text: "запуск принят" });
    if (request.mode !== "start") state.sessionId = request.sessionId;
    const controller = new AbortController();
    current = controller;

    // После итогового события отрезок закрыт: resume может прийти раньше, чем launch вернётся.
    const emit = (event: NewEvent): void => {
      if (current !== controller) return;
      record(request.runId, event);
      // Только после записи: непрошедший итог оставляет отрезок открытым для error.
      if (isFinal(event)) current = null;
    };
    void (async () => {
      try {
        const spentUsd = request.mode === "start" ? 0 : spentBySession.get(request.sessionId);
        await launch(request, emit, controller.signal, spentUsd);
        emit({ type: "error", message: "запуск закончился без итога" });
      } catch (error) {
        emit({ type: "error", message: error instanceof Error ? error.message : String(error) });
      }
    })();
  }

  function stream(after: number, res: ServerResponse): void {
    const send = (event: RunnerEvent) => {
      if (event.seq > after) res.write(`${JSON.stringify(event)}\n`);
    };
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.write("\n"); // первый байт сразу: у Sprite на него 100 секунд
    events.forEach(send);
    listeners.add(send);
    const keepalive = setInterval(() => res.write("\n"), KEEPALIVE_MS);
    res.on("close", () => {
      clearInterval(keepalive);
      listeners.delete(send);
    });
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://runner");
    const route = `${req.method} ${url.pathname}`;
    if (route === "POST /run") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return reply(res, 400, { error: "тело — не JSON" });
      }
      const request = RunRequestSchema.safeParse(body);
      if (!request.success) return reply(res, 400, { error: request.error.message });
      if (current) return reply(res, 409, { error: "запуск уже идёт" });
      start(request.data);
      return reply(res, 202);
    }
    if (route === "POST /stop") {
      if (!current) return reply(res, 409, { error: "ничего не идёт" });
      current.abort();
      return reply(res, 202);
    }
    if (route === "GET /events") {
      const after = Number(url.searchParams.get("after") ?? 0);
      if (!Number.isInteger(after) || after < 0) return reply(res, 400, { error: "after — целое число от 0" });
      return stream(after, res);
    }
    if (route === "GET /state") return reply(res, 200, state);
    reply(res, 404, { error: "нет такого маршрута" });
  }

  restore();
  return createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      console.error(error);
      res.destroy();
    });
  });
}

function isFinal<E extends NewEvent>(event: E): event is Extract<E, { type: "deferred" | "done" | "stopped" | "error" }> {
  return event.type === "deferred" || event.type === "done" || event.type === "stopped" || event.type === "error";
}

function reply(res: ServerResponse, status: number, body?: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body === undefined ? undefined : JSON.stringify(body));
}

if (import.meta.main) {
  // Порт SPEC §6; переменные нужны стенду с другой папкой и тестам.
  const port = Number(process.env.DEPUTY_RUNNER_PORT || 8090);
  const eventsFile = process.env.DEPUTY_EVENTS_FILE || "/opt/deputy/data/events.jsonl";
  const cwd = resolve(process.env.DEPUTY_PROJECT_DIR || join(homedir(), "project"));
  const server = createRunnerServer({ eventsFile, launch: makeProjectLaunch({ query: sdkQuery, cwd }) });
  server.listen(port, () => {
    const address = server.address() as { port: number };
    console.log(`runner: порт ${address.port}, проект ${cwd}, события ${eventsFile}`);
  });
}
