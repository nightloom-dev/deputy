// Цикл ночи (SPEC §4, §7). Порядок шага неизменен: pending → чекпоинт → решение → итог → resume.
// Восстановление, переподключение, лимиты и переделка — отдельные задачи модуля.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import {
  RunnerEventSchema,
  type Decide, type Night, type NightLimits, type Rules, type RunnerEvent, type RunRequest, type Sprites,
} from "../contract.ts";
import type { Db } from "./db.ts";

const AWAKE_MINUTES = 15;
const RENEW_MS = 10 * 60_000;
const LEASE_TIMEOUT_MS = 30_000; // зависшая команда не должна держать очередь вызовов

/** HTTP-клиент runner одного Sprite (contracts/runner.md). */
export type Runner = {
  run: (request: RunRequest) => Promise<void>;
  /** События после номера after; соединение держится, пока потребитель не выйдет из цикла. */
  events: (after: number) => AsyncIterable<RunnerEvent>;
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
      const response = await fetcher(`${base}/events?after=${after}`);
      if (!response.ok || !response.body) throw new Error(`runner: GET /events ответил ${response.status}`);
      let rest = "";
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        const lines = (rest + chunk).split("\n");
        rest = lines.pop() ?? "";
        // пустая строка — сигнал, что соединение живо
        for (const line of lines) if (line.trim()) yield RunnerEventSchema.parse(JSON.parse(line));
      }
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
};

type Deferred = Extract<RunnerEvent, { type: "deferred" }>;
type Started = { runId: string; task: string; rules: Rules; limits: NightLimits };

/** settled — дождаться конца всех начатых ночей. */
export function makeNight(deps: NightDeps): Night & { settled: () => Promise<void> } {
  const { db, sprites, keepAwake, now, newId = randomUUID } = deps;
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

  async function answer(runner: Runner, night: Started, id: string, event: Deferred) {
    const since = now().getTime();
    try {
      await sprites.checkpoint(deps.sprite, id);
      db.recordResult(id, { checkpointId: id });
    } catch (error) {
      // без чекпоинта решение принимается, но «Переделать» выключена (SPEC §7)
      db.recordResult(id, { checkpointError: message(error) });
    }
    const { tool, input, category, sessionId, toolUseId } = event;
    const { verdict, ...result } = await deps.decide({ tool, input, category, projectType: night.rules.projectType });
    db.recordResult(id, { ...result, verdict, pauseMs: now().getTime() - since });
    db.setDecisionStatus(id, "decided");
    await runner.run({ ...segment(night), mode: "resume", sessionId, toolUseId, verdict });
  }

  const segment = ({ runId, rules, limits }: Started) => ({
    runId, rules, limits: { maxTurns: limits.maxTurns, maxBudgetUsd: limits.maxBudgetUsd },
  });

  async function follow(night: Started) {
    const runner = deps.runner(deps.sprite);
    await runner.run({ ...segment(night), mode: "start", prompt: night.task });
    // файл событий на work общий для всех ночей: чужие runId пропускаем
    for await (const event of runner.events(0)) {
      if (event.runId !== night.runId) continue;
      let decisionId: string | undefined;
      db.handleEvent(night.runId, event.seq, () => {
        decisionId = record(night.runId, event);
      });
      if (decisionId && event.type === "deferred") await answer(runner, night, decisionId, event);
      if (event.type === "done" || event.type === "stopped") return;
    }
    throw new Error("поток событий закрылся до конца ночи");
  }

  async function drive(night: Started) {
    // неудачное продление или отпускание не роняет ночь: следующее повторит, а аренда истечёт сама
    const hold = () => keepAwake.hold(night.runId, AWAKE_MINUTES).catch(() => {});
    const renew = setInterval(hold, RENEW_MS);
    try {
      await hold();
      await follow(night);
    } catch (error) {
      db.updateRun(night.runId, { status: "failed", stopReason: message(error) });
    } finally {
      clearInterval(renew);
      await keepAwake.release(night.runId).catch(() => {});
    }
  }

  return {
    start: async ({ task, rules, limits }) => {
      const runId = newId();
      db.createRun({ id: runId, sprite: deps.sprite, task, rules, limits });
      const night = drive({ runId, task, rules, limits }).finally(() => running.delete(night));
      running.add(night);
      return runId;
    },
    recover: async () => {
      throw new Error("не готово: восстановление после перезапуска");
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
