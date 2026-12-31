// Night loop (SPEC §4, §7). The order of a step is fixed: pending → checkpoint → decision → result → resume.
// Failures: the SPEC §7 table. A failure never turns into permission.
// Night limits are the remainder for each segment, hours are counted here (A-25).
// A redo is a fork from the decision checkpoint and the same session on it with the owner's answer, without decide
// (ADR-0010, A-43).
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
const SILENCE_MS = 60_000; // runner sends an empty line every 15 s (contracts/runner.md): 4 missed = no link
const REQUEST_TIMEOUT_MS = 30_000; // POST /run, POST /stop and GET /state: the whole answer, with the body
const LEASE_TIMEOUT_MS = 30_000; // a hung command must not hold the queue of calls
const ATTEMPTS = 8; // in a row without progress: with the pauses that is about two minutes
const backoff = (attempt: number) => Math.min(1000 * 2 ** (attempt - 1), 30_000);
const STOP_RETRY_MS = 30_000;
const SLOT_RETRY_MS = 5_000; // the platform holds the slot of a deleted Sprite for about 30 s (H-11)
const SLOT_RETRIES = 90_000 / SLOT_RETRY_MS;
const MAX_TIMER_MS = 2 ** 31 - 1; // setTimeout cannot go longer
// after a bare refusal Claude ends with a question to the owner (H-3): at night there is no one to answer
const CARRY_ON = "Pick another way yourself and continue the task";

/** The limit of the whole night ran out: do not start a new segment. message: stop_reason. */
class LimitReached extends Error {}

/** HTTP client of the runner of one Sprite (contracts/runner.md). */
export type Runner = {
  run: (request: RunRequest) => Promise<void>;
  /** Events after number after; the connection stays until the consumer leaves the loop or signal fires. */
  events: (after: number, signal?: AbortSignal) => AsyncIterable<RunnerEvent>;
  state: () => Promise<RunnerState>;
  /** Interrupt the current turn: stopped arrives. */
  stop: () => Promise<void>;
};

export function makeRunner(sprite: string, fetcher: typeof fetch = fetch): Runner {
  const base = `http://runner--${sprite}.sprite.internal`;
  /** Request with a short answer: on a half-open connection do not wait for the default fetch timeout. */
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
      /** We wait only for the network: while the consumer is busy with an event, silence does not count. */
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
          // an empty line is a signal that the connection is alive
          for (const line of lines) if (line.trim()) yield RunnerEventSchema.parse(JSON.parse(line));
        }
      } finally {
        await reader.cancel().catch(() => {}); // after a break the stream is already errored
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
  /** Take or extend the lease named name for minutes minutes. */
  hold: (name: string, minutes: number) => Promise<void>;
  release: (name: string) => Promise<void>;
};

const spriteEnv = (args: string[]) => promisify(execFile)("sprite-env", args, { timeout: LEASE_TIMEOUT_MS });

/**
 * Keep-awake of the own Sprite (on Sprites it is `sprite-env keep-awake`). There is one nameless lease per machine:
 * release it when no name is left. Commands go in a queue: an extension does not overtake the release.
 */
export function makeKeepAwake(exec: (args: string[]) => Promise<unknown> = spriteEnv): KeepAwake {
  const held = new Set<string>();
  let last: Promise<unknown> = Promise.resolve();
  const queue = async (args: string[]) => {
    const next = last.then(() => exec(["keep-awake", ...args]));
    last = next.catch(() => {}); // the caller gets the error, the queue goes on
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
  sprite: string; // where Claude works
  runner: (sprite: string) => Runner;
  keepAwake: KeepAwake;
  now: () => Date;
  newId?: () => string;
  /** Address of the app on the Sprite, for the report (A-63); not set: runs.app_url is empty. */
  appUrl?: (sprite: string) => string;
  /** Pause before a retry. */
  pause?: (ms: number) => Promise<void>;
};

type Asked = { question: string; options: { label: string }[] };

/** The owner's answer to a decision (A-43): allowed becomes a denial, denied and held become permission. */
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

/** What exactly the owner chose or rejected: fields of the card redo:<decision id>:<run id> (contracts/cards.md). */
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
  // a call with several questions gives one card: about the first of the redone ones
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

/** The night in memory: all else is taken from the database, so it survives a restart. */
type Watch = { runId: string; runner: Runner; turns?: number; expired: AbortController };

/** settled: wait for the end of all started nights. */
export function makeNight(deps: NightDeps): Night & { settled: () => Promise<void> } {
  const { db, sprites, keepAwake, now, newId = randomUUID } = deps;
  const pause = deps.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const running = new Set<Promise<void>>();

  /** How many milliseconds of the night are left: from started_at, so it survives a restart. */
  const timeLeft = (runId: string) => {
    const { startedAt, limits } = load(runId);
    return Date.parse(startedAt) + limits.maxHours * 3_600_000 - now().getTime();
  };

  const addCost = (runId: string, costUsd: number) =>
    db.updateRun(runId, { costUsd: (db.getRun(runId)?.costUsd ?? 0) + costUsd });

  /** All that is written with last_seq. Returns the decision ID if the event needs an answer or (held) a summary. */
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
        // only night sends /stop, and only because of time
        db.updateRun(runId, {
          status: "stopped",
          stopReason: event.reason === "request" && timeLeft(runId) <= 0 ? "time" : event.reason,
        });
        return;
      // progress and drift change nothing; after error the night can go on (contracts/runner.md)
    }
  }

  function load(runId: string) {
    const run = db.getRun(runId);
    if (!run) throw new Error(`no such record: ${runId}`);
    return run;
  }

  /**
   * Event numbers on work only grow. Lower than what was read: the file is lost or rolled back: new events
   * come under numbers already read, so the run cannot be read to the end.
   */
  async function checkLog({ runId, runner }: Watch, state: RunnerState) {
    const { lastSeq } = load(runId);
    if (state.lastSeq >= lastSeq) return;
    if (state.runId === runId && state.status === "running") await runner.stop().catch(() => {});
    throw new Error(`work lost events: the runner's last is ${state.lastSeq}, already read ${lastSeq}`);
  }

  /**
   * Turns of past segments. The database does not have them, so after a restart they are counted from the runner
   * events up to last_seq; follow adds the rest.
   */
  async function countTurns(night: Watch) {
    const { runId, runner, expired } = night;
    const { lastSeq } = load(runId);
    if (!lastSeq) return 0;
    for (let attempt = 1; ; attempt++) {
      // runner does not answer: the stream below breaks by itself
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

  /** Common part of a request with the remaining limits for a segment. With a zero remainder no segment starts. */
  async function segment(night: Watch) {
    night.turns ??= await countTurns(night);
    const { rules, limits, costUsd } = load(night.runId);
    const maxTurns = limits.maxTurns - night.turns;
    // rounding removes the tails of adding fractions: 1e-16 of a dollar is not a remainder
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
    // the owner's ban on a redo: the instruction to Claude is added on sending; database and page hold only their words
    if (verdict.kind === "deny" && redoDecisionId && db.getDecision(redoDecisionId)?.toolUseId === toolUseId) {
      verdict = { ...verdict, reason: `${verdict.reason}\n${CARRY_ON}` };
    }
    return { ...(await segment(night)), mode: "resume", sessionId, toolUseId, verdict };
  }

  /** The last answer that this night gives to the session. */
  const lastAnswered = (runId: string) =>
    db.listDecisions(runId).filter((d) => d.toolUseId && d.status === "decided").at(-1);

  /**
   * Night time ran out: interrupt the current turn, and repeat until the night ends. No turn and nothing read since
   * the last check: nothing to wait for: cut the read, the run ends because of time. Returns a cancel.
   */
  function watchClock({ runId, runner, expired }: Watch) {
    let idleSeq: number | undefined;
    let timer: NodeJS.Timeout;
    let over = false;
    const stop = async () => {
      const state = await runner.state();
      // do not touch a foreign turn on the same Sprite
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
        // failed: the next tick retries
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
   * Time ran out and the read is already cut: POST /run could arrive after that, so interrupt the own current turn
   * before finishing the run. If all attempts fail, the run is finished anyway.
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

  /** POST /run with retries. A refusal (and 409) is not final: /state shows whether the request was accepted before. */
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

  /** A pending decision: checkpoint, decision, result, resume. What is recorded is not repeated after a restart. */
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
        // without a checkpoint the decision is taken, but “Redo” is disabled (SPEC §7)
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
   * A held call in words (ADR-0031): only summary is taken from decide, hold is already recorded. The night does not
   * wait for it; the report lives without a description, so a failure is swallowed.
   */
  function describeHeld(id: string, projectType: string) {
    const call: Promise<void> = (async () => {
      const { tool, input } = db.getDecision(id)!;
      const { summary } = await deps.decide({ tool, input, category: "irreversible", projectType });
      // without a model answer decide builds summary from the command (A-50): that is not a description
      if (summary && summary !== tool && !summary.startsWith(`${tool}: `)) db.recordResult(id, { summary });
    })()
      .catch(() => {})
      .finally(() => running.delete(call));
    running.add(call);
  }

  /** Reconciliation with /state after a break, failure or restart: what runner waits for from deputy. */
  async function reconcile(night: Watch, state: RunnerState) {
    await checkLog(night, state);
    const run = load(night.runId);
    const ours = state.runId === run.id;
    // the fork still has the source night's events: the owner's answer did not reach runner, this is not a continuation
    if (!ours && run.parentRunId) return deliver(night, await resumeRequest(night, lastAnswered(run.id)!.id));
    // there are unread events or a turn is going: reading on is enough
    if (ours && (state.lastSeq > run.lastSeq || ["running", "done", "stopped"].includes(state.status))) return;
    // the flag is written before POST /run: better to stop the night than to continue it twice (ADR-0019)
    const once = () => {
      if (run.continued) throw new Error("work restarted again");
      db.updateRun(run.id, { continued: true });
    };
    if (!run.sessionId) {
      // runner had accepted the run and lost it before started: the repeated start is that single continuation
      if (ours) once();
      return deliver(night, await startRequest(night));
    }
    const last = lastAnswered(run.id);
    // deferred: runner waits for an answer that did not arrive; otherwise work lost the turn: continue once
    if (!ours || state.status !== "deferred") {
      once();
      // there is nothing to answer yet (ADR-0025)
      if (!last) return deliver(night, { ...(await segment(night)), mode: "continue", sessionId: run.sessionId });
    }
    if (last) await deliver(night, await resumeRequest(night, last.id));
  }

  /** A broken connection is not an error: the stream just ends. Processing errors do not get here. */
  async function* untilBroken(events: AsyncIterable<RunnerEvent>) {
    try {
      yield* events;
    } catch {
      // reconnect from the last number
    }
  }

  /** Reads events until the end of the night, reconnecting from the last number. */
  async function follow(night: Watch, lost: boolean) {
    const { runId, runner, expired } = night;
    let failures = 0;
    for (;;) {
      // null: runner does not answer: wait and ask again
      const state = lost ? await runner.state().catch(() => null) : undefined;
      if (state !== null) {
        if (state) await reconcile(night, state);
        if (state?.runId === runId && state.status === "running") failures = 0;
        // the events file on work is shared by all nights: skip foreign runId
        for await (const event of untilBroken(runner.events(load(runId).lastSeq, expired.signal))) {
          if (event.runId !== runId) continue;
          let decisionId: string | undefined;
          // a repeat of a processed event writes nothing and needs no answer
          const fresh = db.handleEvent(runId, event.seq, () => {
            decisionId = record(runId, event);
          });
          if (fresh) failures = 0;
          // countTurns takes the turns not counted yet from this same stream
          if (fresh && "turns" in event && night.turns !== undefined) night.turns += event.turns;
          if (decisionId) {
            if (event.type === "held") describeHeld(decisionId, load(runId).rules.projectType);
            else await answer(night, decisionId);
          }
          if (event.type === "done" || event.type === "stopped") return;
          // a turn could break off without a broken connection
          if (fresh && event.type === "error") {
            const after = await runner.state().catch(() => null);
            // do not skip reconciliation without /state: the stream may stay silent forever, so leave and reconnect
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
    // a failed extension or release does not bring the night down: the next retries, the lease expires by itself
    const hold = () => keepAwake.hold(runId, AWAKE_MINUTES).catch(() => {});
    const renew = setInterval(hold, RENEW_MS);
    let stopClock: (() => void) | undefined;
    let night: Watch | undefined;
    try {
      await hold();
      night = { runId, runner: deps.runner(load(runId).sprite), expired: new AbortController() };
      // new run: there are no events yet, nothing to count
      if (!recovering) night.turns = 0;
      stopClock = watchClock(night);
      const pending = db.listDecisions(runId).find((d) => d.status === "pending");
      if (pending) await answer(night, pending.id);
      else if (!recovering) {
        // a redo starts from the recorded owner answer, a normal night from the task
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

  /** The number of the last event in the fork is the decision's deferred: the new night is read from it (A-41). */
  async function forkSeq(sprite: string) {
    const runner = deps.runner(sprite);
    for (let attempt = 1; ; attempt++) {
      try {
        return (await runner.state()).lastSeq; // the first request wakes the fork
      } catch (error) {
        if (attempt === ATTEMPTS) throw error;
        await pause(backoff(attempt));
      }
    }
  }

  /** Right after the previous fork is deleted its slot is still taken: free_plan_limit is then retried. */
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

  /** Fork from the decision checkpoint. The previous fork is deleted first: Free has three Sprites. */
  async function makeFork(checkpointId: string, source: string, name: string, replaceFork: boolean) {
    const previous = db.listRuns().find((run) => run.parentRunId);
    if (previous) {
      if (!replaceFork) throw new Error(`a fork already exists (${previous.sprite}): confirm deleting it`);
      // 404: it is gone (a past attempt deleted it and created no new one); otherwise the Sprite would stay forever
      await sprites.destroy(previous.sprite).catch((error: unknown) => {
        if (error instanceof PlatformError && error.status === 404) return;
        throw new Error(`previous fork ${previous.sprite} was not deleted: ${message(error)}`, { cause: error });
      });
    }
    try {
      await (previous ? forkIntoFreed : sprites.fork)(source, checkpointId, name);
      return await forkSeq(name);
    } catch (error) {
      await sprites.destroy(name).catch(() => {}); // an unfinished fork must not take a slot
      throw new Error(`fork was not created: ${message(error)}`, { cause: error });
    }
  }

  async function redo({ decisionId, reason, answers, replaceFork }: Parameters<Night["redo"]>[0]) {
    const decision = db.getDecision(decisionId);
    if (!decision) throw new Error(`no such record: ${decisionId}`);
    const words = reason.trim();
    if (!words) throw new Error("redo: write a reason");
    const parent = load(decision.runId);
    // the only slot for a fork is taken by itself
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
    // the card is built before the fork: after it there is no way to refuse, there is no runs row yet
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
    // the owner's answer is recorded as a decision of the new night: after a restart deputy sends that same one
    db.handleEvent(runId, seq, () => {
      const id = newId();
      const { category, tool, input, summary } = decision;
      // in one transaction with the decision: a failure does not leave two cards on (ADR-0026)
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

  // redos go one by one: two at once would not see each other's fork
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
      redoing = next.catch(() => {}); // the caller gets the refusal
      return next;
    },
    settled: async () => {
      // the night adds descriptions of held calls while it is going
      while (running.size) await Promise.all(running);
    },
  };
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
