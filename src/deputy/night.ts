// Цикл ночи (SPEC §4, §7). Порядок шага неизменен: pending → чекпоинт → решение → итог → resume.
// Сбои — таблица SPEC §7. Сбой никогда не превращается в разрешение.
// Лимиты ночи — остаток на каждый отрезок, часы считаются здесь (A-25).
// Переделка — форк с чекпоинта решения и та же сессия на нём с ответом владельца, без decide (ADR-0010, A-43).
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import {
  ACTION_OPTION, RunnerEventSchema, RunnerStateSchema,
  type Card, type Decide, type Night, type RunnerEvent, type RunnerState, type RunRequest, type Sprites, type Verdict,
} from "../contract.ts";
import type { Db, DecisionRecord } from "./db.ts";
import { PlatformError } from "./sprites.ts";

const AWAKE_MINUTES = 15;
const RENEW_MS = 10 * 60_000;
const SILENCE_MS = 60_000; // runner шлёт пустую строку каждые 15 с (contracts/runner.md): четыре пропущены — соединения нет
const REQUEST_TIMEOUT_MS = 30_000; // POST /run, POST /stop и GET /state: ответ целиком, вместе с телом
const LEASE_TIMEOUT_MS = 30_000; // зависшая команда не должна держать очередь вызовов
const ATTEMPTS = 8; // подряд без толку: с паузами это около двух минут
const backoff = (attempt: number) => Math.min(1000 * 2 ** (attempt - 1), 30_000);
const STOP_RETRY_MS = 30_000;
const SLOT_RETRY_MS = 5_000; // платформа держит место удалённого Sprite около 30 с (H-11)
const SLOT_RETRIES = 90_000 / SLOT_RETRY_MS;
const MAX_TIMER_MS = 2 ** 31 - 1; // дольше setTimeout не умеет
// после голого отказа Claude заканчивает вопросом владельцу (H-3): ночью отвечать некому
const CARRY_ON = "Pick another way yourself and continue the task";

/** Лимит всей ночи вышел: новый отрезок не начинаем. message — stop_reason. */
class LimitReached extends Error {}

/** HTTP-клиент runner одного Sprite (contracts/runner.md). */
export type Runner = {
  run: (request: RunRequest) => Promise<void>;
  /** События после номера after; соединение держится, пока потребитель не выйдет из цикла или не сработает signal. */
  events: (after: number, signal?: AbortSignal) => AsyncIterable<RunnerEvent>;
  state: () => Promise<RunnerState>;
  /** Прервать идущий ход: придёт stopped. */
  stop: () => Promise<void>;
};

export function makeRunner(sprite: string, fetcher: typeof fetch = fetch): Runner {
  const base = `http://runner--${sprite}.sprite.internal`;
  /** Запрос с коротким ответом: при полуоткрытом соединении не ждём дефолтного таймаута fetch. */
  async function ask<T>(method: string, path: string, init: RequestInit, read: (response: Response) => T | Promise<T>) {
    const late = new AbortController();
    const reason = new Error(`runner: ${method} ${path} did not respond`);
    const timer = setTimeout(() => late.abort(reason), REQUEST_TIMEOUT_MS);
    try {
      return await read(await fetcher(`${base}${path}`, { ...init, method, signal: late.signal }));
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    run: (request) =>
      ask("POST", "/run", { headers: { "content-type": "application/json" }, body: JSON.stringify(request) }, (response) => {
        if (response.status !== 202) throw new Error(`runner: POST /run returned ${response.status}`);
      }),
    events: async function* (after, signal) {
      const silent = new AbortController();
      /** Ждём только сеть: пока потребитель занят событием, тишина не считается. */
      const heard = async <T>(pending: Promise<T>) => {
        const timer = setTimeout(() => silent.abort(new Error("runner: GET /events went silent")), SILENCE_MS);
        try {
          return await pending;
        } finally {
          clearTimeout(timer);
        }
      };
      const aborts = signal ? AbortSignal.any([silent.signal, signal]) : silent.signal;
      const response = await heard(fetcher(`${base}/events?after=${after}`, { signal: aborts }));
      if (!response.ok || !response.body) throw new Error(`runner: GET /events returned ${response.status}`);
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      try {
        let rest = "";
        for (;;) {
          const { done, value } = await heard(reader.read());
          if (done) return;
          const lines = (rest + value).split("\n");
          rest = lines.pop() ?? "";
          // пустая строка — сигнал, что соединение живо
          for (const line of lines) if (line.trim()) yield RunnerEventSchema.parse(JSON.parse(line));
        }
      } finally {
        await reader.cancel().catch(() => {}); // после обрыва поток уже с ошибкой
      }
    },
    state: () =>
      ask("GET", "/state", {}, async (response) => {
        if (!response.ok) throw new Error(`runner: GET /state returned ${response.status}`);
        return RunnerStateSchema.parse(await response.json());
      }),
    stop: () =>
      ask("POST", "/stop", {}, (response) => {
        if (response.status !== 202) throw new Error(`runner: POST /stop returned ${response.status}`);
      }),
  };
}

type KeepAwake = {
  /** Взять или продлить аренду с именем name на minutes минут. */
  hold: (name: string, minutes: number) => Promise<void>;
  release: (name: string) => Promise<void>;
};

const spriteEnv = (args: string[]) => promisify(execFile)("sprite-env", args, { timeout: LEASE_TIMEOUT_MS });

/**
 * Keep-awake своего Sprite (на Sprites 2 — `sprite-env keep-awake`). Аренда на машину одна и имени не имеет:
 * отпускаем, когда не осталось ни одного имени. Команды идут по очереди — продление не обгонит отпускание.
 */
export function makeKeepAwake(exec: (args: string[]) => Promise<unknown> = spriteEnv): KeepAwake {
  const held = new Set<string>();
  let last: Promise<unknown> = Promise.resolve();
  const queue = async (args: string[]) => {
    const next = last.then(() => exec(["keep-awake", ...args]));
    last = next.catch(() => {}); // ошибку получает вызвавший, очередь идёт дальше
    await next;
  };
  return {
    hold: async (name, minutes) => {
      held.add(name);
      await queue(["--for", `${minutes}m`]);
    },
    release: async (name) => {
      held.delete(name);
      if (held.size === 0) await queue(["--release"]);
    },
  };
}

export type NightDeps = {
  db: Db;
  decide: Decide;
  sprites: Sprites;
  sprite: string; // где работает Claude
  runner: (sprite: string) => Runner;
  keepAwake: KeepAwake;
  now: () => Date;
  newId?: () => string;
  /** Адрес приложения на Sprite, для отчёта (A-63); не задан — runs.app_url пуст. */
  appUrl?: (sprite: string) => string;
  /** Пауза перед повтором. */
  pause?: (ms: number) => Promise<void>;
};

type Asked = { question: string; options: { label: string }[] };

/** Ответ владельца на решение (A-43): разрешённое — запрет, запрещённое и отложенное — разрешение. */
function ownerVerdict(decision: DecisionRecord, previous: Verdict, reason: string, answers?: Verdict["answers"]): Verdict {
  if (decision.category !== "question") {
    return { kind: previous.kind === "allow" ? "deny" : "allow", reason };
  }
  const asked = (decision.input as { questions: Asked[] }).questions.map((q) => q.question);
  const given = Object.entries(answers ?? {});
  const blank = (answer: string | string[]) => {
    const picked = [answer].flat();
    return !picked.length || picked.some((option) => !option.trim());
  };
  if (!given.length || !given.every(([question, answer]) => asked.includes(question) && !blank(answer))) {
    throw new Error("redo of a question: pick a new answer to the question that was asked");
  }
  return { kind: "answer", reason, answers: { ...previous.answers, ...answers } };
}

/** Что именно владелец выбрал или отверг — поля карточки redo:<id решения>:<id запуска> (contracts/cards.md). */
function redoChoice(decision: DecisionRecord, verdict: Verdict, answers: Verdict["answers"]) {
  if (verdict.kind !== "answer") {
    const allowed = verdict.kind === "allow";
    return {
      question: decision.summary ?? decision.tool,
      options: [ACTION_OPTION],
      recommended: null,
      chosen: allowed ? ACTION_OPTION : null,
      rejected: allowed ? [] : [ACTION_OPTION],
    };
  }
  // вызов с несколькими вопросами даёт одну карточку: про первый из переделанных
  const { question, options } = (decision.input as { questions: Asked[] }).questions.find((q) => answers?.[q.question])!;
  const chosen = [answers![question]!].flat();
  const labels = options.map((o) => o.label);
  return {
    question,
    options: labels,
    recommended: labels.find((label) => /\(recommended\)/i.test(label)) ?? null,
    chosen: chosen.join(", "),
    rejected: labels.filter((label) => !chosen.includes(label)),
  };
}

/** Ночь в памяти: всё остальное берётся из базы, поэтому переживает перезапуск. */
type Watch = { runId: string; runner: Runner; turns?: number; expired: AbortController };

/** settled — дождаться конца всех начатых ночей. */
export function makeNight(deps: NightDeps): Night & { settled: () => Promise<void> } {
  const { db, sprites, keepAwake, now, newId = randomUUID } = deps;
  const pause = deps.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const running = new Set<Promise<void>>();

  /** Сколько миллисекунд ночи осталось: от started_at, поэтому переживает перезапуск. */
  const timeLeft = (runId: string) => {
    const { startedAt, limits } = load(runId);
    return Date.parse(startedAt) + limits.maxHours * 3_600_000 - now().getTime();
  };

  const addCost = (runId: string, costUsd: number) =>
    db.updateRun(runId, { costUsd: (db.getRun(runId)?.costUsd ?? 0) + costUsd });

  /** Всё, что пишется вместе с last_seq. Возвращает ID решения, если на событие надо ответить или (held) его описать. */
  function record(runId: string, event: RunnerEvent): string | undefined {
    switch (event.type) {
      case "started":
        db.updateRun(runId, { sessionId: event.sessionId });
        return;
      case "deferred": {
        const id = newId();
        const { toolUseId, category, tool, input } = event;
        db.createDecision({ id, runId, toolUseId, category, tool, input });
        db.updateRun(runId, { sessionId: event.sessionId });
        addCost(runId, event.costUsd);
        return id;
      }
      case "held": {
        const id = newId();
        const { tool, input, reason } = event;
        db.createDecision({ id, runId, category: "irreversible", tool, input, status: "held" });
        db.recordResult(id, { verdict: { kind: "hold", reason } });
        return id;
      }
      case "slipped":
        db.createDecision({
          id: newId(), runId, category: "other", tool: "drift", input: { files: event.files }, status: "slipped",
        });
        return;
      case "done":
        addCost(runId, event.costUsd);
        db.updateRun(runId, { status: "done" });
        return;
      case "stopped":
        addCost(runId, event.costUsd);
        // /stop шлёт только night и только по времени
        db.updateRun(runId, {
          status: "stopped",
          stopReason: event.reason === "request" && timeLeft(runId) <= 0 ? "time" : event.reason,
        });
        return;
      // progress и drift ничего не меняют; после error ночь может продолжиться (contracts/runner.md)
    }
  }

  function load(runId: string) {
    const run = db.getRun(runId);
    if (!run) throw new Error(`no such record: ${runId}`);
    return run;
  }

  /**
   * Номера событий на work только растут. Меньше прочитанного — файл потерян или откатан: новые события
   * придут под уже прочитанными номерами, дочитать запуск нечем.
   */
  async function checkLog({ runId, runner }: Watch, state: RunnerState) {
    const { lastSeq } = load(runId);
    if (state.lastSeq >= lastSeq) return;
    if (state.runId === runId && state.status === "running") await runner.stop().catch(() => {});
    throw new Error(`work lost events: the runner's last is ${state.lastSeq}, already read ${lastSeq}`);
  }

  /**
   * Ходы прошлых отрезков. В базе их нет, поэтому после перезапуска считаются по событиям runner
   * до last_seq; дальше их прибавляет follow.
   */
  async function countTurns(night: Watch) {
    const { runId, runner, expired } = night;
    const { lastSeq } = load(runId);
    if (!lastSeq) return 0;
    for (let attempt = 1; ; attempt++) {
      // runner не отвечает — поток ниже оборвётся сам
      const state = await runner.state().catch(() => null);
      if (state) await checkLog(night, state);
      let turns = 0;
      for await (const event of untilBroken(runner.events(0, expired.signal))) {
        if (event.runId === runId && event.seq <= lastSeq && "turns" in event) turns += event.turns;
        if (event.seq >= lastSeq) return turns;
      }
      expired.signal.throwIfAborted();
      if (attempt === ATTEMPTS) throw new Error("cannot count turns of earlier segments: the event stream keeps breaking");
      await pause(backoff(attempt));
    }
  }

  /** Общая часть запроса с остатком лимитов на отрезок. С нулевым остатком отрезок не начинается. */
  async function segment(night: Watch) {
    night.turns ??= await countTurns(night);
    const { rules, limits, costUsd } = load(night.runId);
    const maxTurns = limits.maxTurns - night.turns;
    // округление убирает хвосты сложения дробей: 1e-16 доллара — это не остаток
    const maxBudgetUsd = Math.round((limits.maxBudgetUsd - costUsd) * 1e6) / 1e6;
    if (maxTurns <= 0) throw new LimitReached("turns");
    if (maxBudgetUsd <= 0) throw new LimitReached("budget");
    if (timeLeft(night.runId) <= 0) throw new LimitReached("time");
    return { runId: night.runId, rules, limits: { maxTurns, maxBudgetUsd } };
  }

  const startRequest = async (night: Watch): Promise<RunRequest> =>
    ({ ...(await segment(night)), mode: "start", prompt: load(night.runId).task });

  async function resumeRequest(night: Watch, decisionId: string): Promise<RunRequest> {
    const { sessionId, redoDecisionId } = load(night.runId);
    const decision = db.getDecision(decisionId);
    if (!sessionId || !decision?.toolUseId || !decision.verdict) throw new Error(`nothing to resume with: ${decisionId}`);
    const { toolUseId } = decision;
    let { verdict } = decision;
    // запрет владельца при переделке: указание Claude добавляется при отправке — в базе и на странице только его слова
    if (verdict.kind === "deny" && redoDecisionId && db.getDecision(redoDecisionId)?.toolUseId === toolUseId) {
      verdict = { ...verdict, reason: `${verdict.reason}\n${CARRY_ON}` };
    }
    return { ...(await segment(night)), mode: "resume", sessionId, toolUseId, verdict };
  }

  /** Последний ответ, который эта ночь отдаёт в сессию. */
  const lastAnswered = (runId: string) =>
    db.listDecisions(runId).filter((d) => d.toolUseId && d.status === "decided").at(-1);

  /**
   * Время ночи вышло — прерываем идущий ход, и повторяем, пока ночь не кончится. Хода нет и с прошлой проверки
   * ничего не прочитано — ждать нечего: обрываем чтение, запуск завершается по времени. Возвращает отмену.
   */
  function watchClock({ runId, runner, expired }: Watch) {
    let idleSeq: number | undefined;
    let timer: NodeJS.Timeout;
    let over = false;
    const stop = async () => {
      const state = await runner.state();
      // чужой ход на том же Sprite не трогаем
      if (state.runId === runId && state.status === "running") {
        idleSeq = undefined;
        return runner.stop();
      }
      const { lastSeq } = load(runId);
      if (idleSeq === lastSeq) expired.abort(new LimitReached("time"));
      idleSeq = lastSeq;
    };
    const tick = (delay: number) => {
      timer = setTimeout(() => {
        const left = timeLeft(runId);
        if (left > 0) return tick(left);
        // не вышло — повторит следующий тик
        void stop().catch(() => {}).finally(() => {
          if (!over) tick(STOP_RETRY_MS);
        });
      }, Math.min(Math.max(delay, 0), MAX_TIMER_MS));
    };
    tick(timeLeft(runId));
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }

  /**
   * Время вышло и чтение уже оборвано: POST /run мог дойти после этого, поэтому свой идущий ход прерываем
   * перед завершением запуска. Не вышло за все попытки — запуск всё равно завершается.
   */
  async function stopOwnTurn({ runId, runner }: Watch) {
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      try {
        const state = await runner.state();
        if (state.runId === runId && state.status === "running") await runner.stop();
        return;
      } catch {
        if (attempt < ATTEMPTS) await pause(backoff(attempt));
      }
    }
  }

  /** POST /run с повторами. Отказ (и 409) — не приговор: по /state видно, не принят ли запрос раньше. */
  async function deliver({ runId, runner }: Watch, request: RunRequest) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await runner.run(request);
      } catch (error) {
        const state = await runner.state().catch(() => null);
        if (state?.runId === runId && (state.status === "running" || state.lastSeq > load(runId).lastSeq)) return;
        if (attempt === ATTEMPTS) throw error;
        await pause(backoff(attempt));
      }
    }
  }

  /** Решение pending: чекпоинт, решение, итог, resume. После перезапуска уже записанное не повторяется. */
  async function answer(night: Watch, id: string) {
    const since = now().getTime();
    const found = db.getDecision(id);
    if (!found) throw new Error(`no such record: ${id}`);
    const run = load(night.runId);
    if (!found.checkpointId && !found.checkpointError) {
      try {
        await sprites.checkpoint(run.sprite, id);
        db.recordResult(id, { checkpointId: id });
      } catch (error) {
        // без чекпоинта решение принимается, но «Переделать» выключена (SPEC §7)
        db.recordResult(id, { checkpointError: message(error) });
      }
    }
    if (!found.verdict) {
      const { tool, input, category } = found;
      const { verdict, ...result } = await deps.decide({ tool, input, category, projectType: run.rules.projectType });
      db.recordResult(id, { ...result, verdict, pauseMs: now().getTime() - since });
    }
    db.setDecisionStatus(id, "decided");
    await deliver(night, await resumeRequest(night, id));
  }

  /**
   * Отложенное словами (ADR-0031): от decide берётся только summary, hold уже записан. Ночь его не ждёт;
   * без описания отчёт живёт, поэтому сбой глотается.
   */
  function describeHeld(id: string, projectType: string) {
    const call: Promise<void> = (async () => {
      const { tool, input } = db.getDecision(id)!;
      const { summary } = await deps.decide({ tool, input, category: "irreversible", projectType });
      // без ответа модели decide собирает summary из команды (A-50) — это не описание
      if (summary && summary !== tool && !summary.startsWith(`${tool}: `)) db.recordResult(id, { summary });
    })()
      .catch(() => {})
      .finally(() => running.delete(call));
    running.add(call);
  }

  /** Сверка с /state после обрыва, сбоя или перезапуска: чего runner ждёт от deputy. */
  async function reconcile(night: Watch, state: RunnerState) {
    await checkLog(night, state);
    const run = load(night.runId);
    const ours = state.runId === run.id;
    // форк ещё с событиями исходной ночи: ответ владельца до runner не дошёл, это не продолжение
    if (!ours && run.parentRunId) return deliver(night, await resumeRequest(night, lastAnswered(run.id)!.id));
    // есть непрочитанные события или ход идёт — достаточно читать дальше
    if (ours && (state.lastSeq > run.lastSeq || ["running", "done", "stopped"].includes(state.status))) return;
    // признак пишется до POST /run: лучше остановить ночь, чем продолжить её дважды (ADR-0019)
    const once = () => {
      if (run.continued) throw new Error("work restarted again");
      db.updateRun(run.id, { continued: true });
    };
    if (!run.sessionId) {
      // runner уже принимал запуск и потерял его до started: повторный start — то самое единственное продолжение
      if (ours) once();
      return deliver(night, await startRequest(night));
    }
    const last = lastAnswered(run.id);
    // deferred — runner ждёт ответ, который не дошёл; иначе work потерял ход: продолжаем один раз
    if (!ours || state.status !== "deferred") {
      once();
      // отвечать ещё не на что (ADR-0025)
      if (!last) return deliver(night, { ...(await segment(night)), mode: "continue", sessionId: run.sessionId });
    }
    if (last) await deliver(night, await resumeRequest(night, last.id));
  }

  /** Обрыв соединения — не ошибка: поток просто кончается. Ошибки обработки сюда не попадают. */
  async function* untilBroken(events: AsyncIterable<RunnerEvent>) {
    try {
      yield* events;
    } catch {
      // переподключимся с последнего номера
    }
  }

  /** Читает события до конца ночи, переподключаясь с последнего номера. */
  async function follow(night: Watch, lost: boolean) {
    const { runId, runner, expired } = night;
    let failures = 0;
    for (;;) {
      // null — runner не отвечает: ждём и спрашиваем снова
      const state = lost ? await runner.state().catch(() => null) : undefined;
      if (state !== null) {
        if (state) await reconcile(night, state);
        if (state?.runId === runId && state.status === "running") failures = 0;
        // файл событий на work общий для всех ночей: чужие runId пропускаем
        for await (const event of untilBroken(runner.events(load(runId).lastSeq, expired.signal))) {
          if (event.runId !== runId) continue;
          let decisionId: string | undefined;
          // повтор уже обработанного события ничего не пишет и ответа не требует
          const fresh = db.handleEvent(runId, event.seq, () => {
            decisionId = record(runId, event);
          });
          if (fresh) failures = 0;
          // ещё не посчитанные ходы countTurns возьмёт из этого же потока
          if (fresh && "turns" in event && night.turns !== undefined) night.turns += event.turns;
          if (decisionId) {
            if (event.type === "held") describeHeld(decisionId, load(runId).rules.projectType);
            else await answer(night, decisionId);
          }
          if (event.type === "done" || event.type === "stopped") return;
          // ход мог оборваться без обрыва соединения
          if (fresh && event.type === "error") {
            const after = await runner.state().catch(() => null);
            // без /state сверку не пропускаем: поток может молчать вечно — выходим и переподключаемся
            if (!after) break;
            await reconcile(night, after);
          }
        }
        expired.signal.throwIfAborted();
      }
      if (++failures > ATTEMPTS) throw new Error("the event stream closed before the night ended");
      await pause(backoff(failures));
      lost = true;
    }
  }

  async function drive(runId: string, recovering: boolean) {
    // неудачное продление или отпускание не роняет ночь: следующее повторит, а аренда истечёт сама
    const hold = () => keepAwake.hold(runId, AWAKE_MINUTES).catch(() => {});
    const renew = setInterval(hold, RENEW_MS);
    let stopClock: (() => void) | undefined;
    let night: Watch | undefined;
    try {
      await hold();
      night = { runId, runner: deps.runner(load(runId).sprite), expired: new AbortController() };
      // новый запуск: событий ещё нет, считать нечего
      if (!recovering) night.turns = 0;
      stopClock = watchClock(night);
      const pending = db.listDecisions(runId).find((d) => d.status === "pending");
      if (pending) await answer(night, pending.id);
      else if (!recovering) {
        // переделка начинается с записанного ответа владельца, обычная ночь — с задачи
        const redone = lastAnswered(runId);
        await deliver(night, redone ? await resumeRequest(night, redone.id) : await startRequest(night));
      }
      await follow(night, recovering && !pending);
    } catch (error) {
      if (night?.expired.signal.aborted) await stopOwnTurn(night);
      const status = error instanceof LimitReached ? "stopped" : "failed";
      db.updateRun(runId, { status, stopReason: message(error) });
    } finally {
      clearInterval(renew);
      stopClock?.();
      await keepAwake.release(runId).catch(() => {});
    }
  }

  function launch(runId: string, recovering: boolean) {
    const night = drive(runId, recovering).finally(() => running.delete(night));
    running.add(night);
  }

  /** Номер последнего события в форке — это deferred решения: с него читаем новую ночь (A-41). */
  async function forkSeq(sprite: string) {
    const runner = deps.runner(sprite);
    for (let attempt = 1; ; attempt++) {
      try {
        return (await runner.state()).lastSeq; // первый запрос будит форк
      } catch (error) {
        if (attempt === ATTEMPTS) throw error;
        await pause(backoff(attempt));
      }
    }
  }

  /** Сразу после удаления прошлого форка его место ещё занято: free_plan_limit тогда повторяем. */
  async function forkIntoFreed(...args: Parameters<Sprites["fork"]>) {
    for (let retry = 0; ; retry++) {
      try {
        return await sprites.fork(...args);
      } catch (error) {
        const held = error instanceof PlatformError && error.status === 402 && error.code === "free_plan_limit";
        if (!held || retry === SLOT_RETRIES) throw error;
        await pause(SLOT_RETRY_MS);
      }
    }
  }

  /** Форк с чекпоинта решения. Прошлый форк сначала удаляется: на Free три Sprite. */
  async function makeFork(checkpointId: string, source: string, name: string, replaceFork: boolean) {
    const previous = db.listRuns().find((run) => run.parentRunId);
    if (previous) {
      if (!replaceFork) throw new Error(`a fork already exists (${previous.sprite}): confirm deleting it`);
      // 404 — его уже нет (прошлая попытка удалила и не создала новый); иначе Sprite остался бы навсегда
      await sprites.destroy(previous.sprite).catch((error: unknown) => {
        if (error instanceof PlatformError && error.status === 404) return;
        throw new Error(`previous fork ${previous.sprite} was not deleted: ${message(error)}`, { cause: error });
      });
    }
    try {
      await (previous ? forkIntoFreed : sprites.fork)(source, checkpointId, name);
      return await forkSeq(name);
    } catch (error) {
      await sprites.destroy(name).catch(() => {}); // недоделанный форк не должен занимать место
      throw new Error(`fork was not created: ${message(error)}`, { cause: error });
    }
  }

  async function redo({ decisionId, reason, answers, replaceFork }: Parameters<Night["redo"]>[0]) {
    const decision = db.getDecision(decisionId);
    if (!decision) throw new Error(`no such record: ${decisionId}`);
    const words = reason.trim();
    if (!words) throw new Error("redo: write a reason");
    const parent = load(decision.runId);
    // единственное место для форка занято им самим
    if (parent.parentRunId) throw new Error("this is already a redo: redo the decision in the original night");
    if (!decision.checkpointId) {
      throw new Error(`no checkpoint: ${decision.checkpointError ?? "the action was held without a pause"}`);
    }
    const { toolUseId, verdict: previous } = decision;
    const { sessionId } = parent;
    if (!sessionId || !toolUseId || !previous || decision.status !== "decided") {
      throw new Error("the decision is not made yet: nothing to redo");
    }
    const verdict = ownerVerdict(decision, previous, words, answers);

    const runId = newId();
    const sprite = `redo-${runId}`;
    // карточка собирается до форка: после него отказать нечем, строки runs ещё нет
    const card: Card = {
      ...redoChoice(decision, verdict, answers),
      id: `redo-${decision.id}-${runId}`,
      why: words,
      category: decision.category,
      projectType: parent.rules.projectType,
      source: `redo:${decision.id}:${runId}`,
      date: now().toISOString(),
      active: true,
    };
    const seq = await makeFork(decision.checkpointId, parent.sprite, sprite, replaceFork);
    const { task, rules, limits } = parent;
    db.createRun({ id: runId, sprite, task, rules, limits, parentRunId: parent.id, redoDecisionId: decision.id });
    db.updateRun(runId, { appUrl: deps.appUrl?.(sprite) });
    // ответ владельца записан решением новой ночи: после перезапуска deputy отправит его же
    db.handleEvent(runId, seq, () => {
      const id = newId();
      const { category, tool, input, summary } = decision;
      // в одной транзакции с решением: после сбоя не останутся две включённые карточки (ADR-0026)
      for (const old of db.activeCards()) {
        if (old.source.startsWith(`redo:${decision.id}:`)) db.disableCard(old.id);
      }
      db.addCards([card]);
      db.setOwnerVerdict(decision.id, "redo", words);
      db.updateRun(runId, { sessionId });
      db.createDecision({ id, runId, toolUseId, category, tool, input });
      db.recordResult(id, {
        summary: summary ?? undefined, verdict, basis: "cards", cardIds: [card.id], needsOwner: false,
        checkpointError: "owner's answer: redo the decision in the original night",
      });
      db.setDecisionStatus(id, "decided");
    });
    launch(runId, false);
    return runId;
  }

  // переделки по очереди: две сразу не увидели бы форк друг друга
  let redoing: Promise<unknown> = Promise.resolve();

  return {
    start: async ({ task, rules, limits }) => {
      const runId = newId();
      db.createRun({ id: runId, sprite: deps.sprite, task, rules, limits });
      db.updateRun(runId, { appUrl: deps.appUrl?.(deps.sprite) });
      launch(runId, false);
      return runId;
    },
    recover: async () => {
      for (const run of db.unfinishedRuns()) launch(run.id, true);
    },
    redo: (args) => {
      const next = redoing.then(() => redo(args));
      redoing = next.catch(() => {}); // отказ получает вызвавший
      return next;
    },
    settled: async () => {
      // ночь добавляет описания отложенного, пока идёт
      while (running.size) await Promise.all(running);
    },
  };
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
