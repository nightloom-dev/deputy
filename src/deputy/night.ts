// Цикл ночи (SPEC §4, §7). Порядок шага неизменен: pending → чекпоинт → решение → итог → resume.
// Сбои — таблица SPEC §7. Сбой никогда не превращается в разрешение. Лимиты и переделка — отдельные задачи модуля.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import {
  RunnerEventSchema, RunnerStateSchema,
  type Decide, type Night, type RunnerEvent, type RunnerState, type RunRequest, type Sprites,
} from "../contract.ts";
import type { Db } from "./db.ts";

const AWAKE_MINUTES = 15;
const RENEW_MS = 10 * 60_000;
const SILENCE_MS = 60_000; // runner шлёт пустую строку каждые 15 с (contracts/runner.md): четыре пропущены — соединения нет
const LEASE_TIMEOUT_MS = 30_000; // зависшая команда не должна держать очередь вызовов
const ATTEMPTS = 8; // подряд без толку: с паузами это около двух минут
const backoff = (attempt: number) => Math.min(1000 * 2 ** (attempt - 1), 30_000);

/** HTTP-клиент runner одного Sprite (contracts/runner.md). */
export type Runner = {
  run: (request: RunRequest) => Promise<void>;
  /** События после номера after; соединение держится, пока потребитель не выйдет из цикла. */
  events: (after: number) => AsyncIterable<RunnerEvent>;
  state: () => Promise<RunnerState>;
};

export function makeRunner(sprite: string, fetcher: typeof fetch = fetch): Runner {
  const base = `http://runner--${sprite}.sprite.internal`;
  return {
    run: async (request) => {
      const response = await fetcher(`${base}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      });
      if (response.status !== 202) throw new Error(`runner: POST /run ответил ${response.status}`);
    },
    events: async function* (after) {
      const silent = new AbortController();
      /** Ждём только сеть: пока потребитель занят событием, тишина не считается. */
      const heard = async <T>(pending: Promise<T>) => {
        const timer = setTimeout(() => silent.abort(new Error("runner: GET /events молчит")), SILENCE_MS);
        try {
          return await pending;
        } finally {
          clearTimeout(timer);
        }
      };
      const response = await heard(fetcher(`${base}/events?after=${after}`, { signal: silent.signal }));
      if (!response.ok || !response.body) throw new Error(`runner: GET /events ответил ${response.status}`);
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
    state: async () => {
      const response = await fetcher(`${base}/state`);
      if (!response.ok) throw new Error(`runner: GET /state ответил ${response.status}`);
      return RunnerStateSchema.parse(await response.json());
    },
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
  /** Пауза перед повтором. */
  pause?: (ms: number) => Promise<void>;
};

/** Ночь в памяти: всё остальное берётся из базы, поэтому переживает перезапуск. */
type Watch = { runId: string; runner: Runner; continued: boolean };

/** settled — дождаться конца всех начатых ночей. */
export function makeNight(deps: NightDeps): Night & { settled: () => Promise<void> } {
  const { db, sprites, keepAwake, now, newId = randomUUID } = deps;
  const pause = deps.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const running = new Set<Promise<void>>();

  const addCost = (runId: string, costUsd: number) =>
    db.updateRun(runId, { costUsd: (db.getRun(runId)?.costUsd ?? 0) + costUsd });

  /** Всё, что пишется вместе с last_seq. Возвращает ID решения, если на событие надо ответить. */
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
        return;
      }
      case "slipped":
        db.createDecision({
          id: newId(), runId, category: "other", tool: "drift", input: { files: event.files }, status: "slipped",
        });
        return;
      case "done":
      case "stopped":
        addCost(runId, event.costUsd);
        db.updateRun(runId, event.type === "done"
          ? { status: "done" }
          : { status: "stopped", stopReason: event.reason });
        return;
      // progress и drift ничего не меняют; после error ночь может продолжиться (contracts/runner.md)
    }
  }

  function load(runId: string) {
    const run = db.getRun(runId);
    if (!run) throw new Error(`нет такой записи: ${runId}`);
    return run;
  }

  const segment = (runId: string) => {
    const { rules, limits } = load(runId);
    return { runId, rules, limits: { maxTurns: limits.maxTurns, maxBudgetUsd: limits.maxBudgetUsd } };
  };

  const startRequest = (runId: string): RunRequest => ({ ...segment(runId), mode: "start", prompt: load(runId).task });

  function resumeRequest(runId: string, decisionId: string): RunRequest {
    const { sessionId } = load(runId);
    const decision = db.getDecision(decisionId);
    if (!sessionId || !decision?.toolUseId || !decision.verdict) throw new Error(`нечем продолжить: ${decisionId}`);
    return { ...segment(runId), mode: "resume", sessionId, toolUseId: decision.toolUseId, verdict: decision.verdict };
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
    if (!found) throw new Error(`нет такой записи: ${id}`);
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
    await deliver(night, resumeRequest(night.runId, id));
  }

  /** Сверка с /state после обрыва, сбоя или перезапуска: чего runner ждёт от deputy. */
  async function reconcile(night: Watch, state: RunnerState) {
    const run = load(night.runId);
    const ours = state.runId === run.id;
    // есть непрочитанные события или ход идёт — достаточно читать дальше
    if (ours && (state.lastSeq > run.lastSeq || ["running", "done", "stopped"].includes(state.status))) return;
    const once = () => {
      if (night.continued) throw new Error("work перезапустился повторно");
      night.continued = true;
    };
    if (!run.sessionId) {
      // runner уже принимал запуск и потерял его до started: повторный start — то самое единственное продолжение
      if (ours) once();
      return deliver(night, startRequest(run.id));
    }
    const last = db.listDecisions(run.id).filter((d) => d.toolUseId && d.status === "decided").at(-1);
    // deferred — runner ждёт ответ, который не дошёл; иначе work потерял ход: продолжаем один раз
    if (!ours || state.status !== "deferred") {
      if (!last) throw new Error("work перезапустился до первой паузы: продолжить сессию нечем");
      once();
    }
    if (last) await deliver(night, resumeRequest(run.id, last.id));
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
    const { runId, runner } = night;
    let failures = 0;
    for (;;) {
      // null — runner не отвечает: ждём и спрашиваем снова
      const state = lost ? await runner.state().catch(() => null) : undefined;
      if (state !== null) {
        if (state) await reconcile(night, state);
        if (state?.runId === runId && state.status === "running") failures = 0;
        // файл событий на work общий для всех ночей: чужие runId пропускаем
        for await (const event of untilBroken(runner.events(load(runId).lastSeq))) {
          if (event.runId !== runId) continue;
          let decisionId: string | undefined;
          // повтор уже обработанного события ничего не пишет и ответа не требует
          const fresh = db.handleEvent(runId, event.seq, () => {
            decisionId = record(runId, event);
          });
          if (fresh) failures = 0;
          if (decisionId) await answer(night, decisionId);
          if (event.type === "done" || event.type === "stopped") return;
          // ход мог оборваться без обрыва соединения
          if (fresh && event.type === "error") {
            const after = await runner.state().catch(() => null);
            // без /state сверку не пропускаем: поток может молчать вечно — выходим и переподключаемся
            if (!after) break;
            await reconcile(night, after);
          }
        }
      }
      if (++failures > ATTEMPTS) throw new Error("поток событий закрылся до конца ночи");
      await pause(backoff(failures));
      lost = true;
    }
  }

  async function drive(runId: string, recovering: boolean) {
    // неудачное продление или отпускание не роняет ночь: следующее повторит, а аренда истечёт сама
    const hold = () => keepAwake.hold(runId, AWAKE_MINUTES).catch(() => {});
    const renew = setInterval(hold, RENEW_MS);
    try {
      await hold();
      const night: Watch = { runId, runner: deps.runner(load(runId).sprite), continued: false };
      const pending = db.listDecisions(runId).find((d) => d.status === "pending");
      if (pending) await answer(night, pending.id);
      else if (!recovering) await deliver(night, startRequest(runId));
      await follow(night, recovering && !pending);
    } catch (error) {
      db.updateRun(runId, { status: "failed", stopReason: message(error) });
    } finally {
      clearInterval(renew);
      await keepAwake.release(runId).catch(() => {});
    }
  }

  function launch(runId: string, recovering: boolean) {
    const night = drive(runId, recovering).finally(() => running.delete(night));
    running.add(night);
  }

  return {
    start: async ({ task, rules, limits }) => {
      const runId = newId();
      db.createRun({ id: runId, sprite: deps.sprite, task, rules, limits });
      launch(runId, false);
      return runId;
    },
    recover: async () => {
      for (const run of db.unfinishedRuns()) launch(run.id, true);
    },
    redo: async () => {
      throw new Error("не готово: переделка");
    },
    settled: async () => {
      await Promise.all(running);
    },
  };
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
