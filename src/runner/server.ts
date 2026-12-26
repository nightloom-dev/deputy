// HTTP-сервис runner на work: маршруты SPEC §6 и файл событий (docs/architecture/contracts/runner.md).
// Сам запуск Claude приходит аргументом.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname } from "node:path";
import { RunnerEventSchema, RunRequestSchema, type RunnerEvent, type RunnerState, type RunRequest } from "../contract.ts";

type WithoutStamp<E> = E extends unknown ? Omit<E, "seq" | "ts" | "runId"> : never;
/** Событие без номера, времени и ID запуска: их ставит сервер. */
export type NewEvent = WithoutStamp<RunnerEvent>;
/**
 * Один отрезок: до события deferred, done, stopped или error. signal прерывает ход (POST /stop),
 * тогда запуск сам отдаёт stopped с расходом.
 */
export type Launch = (request: RunRequest, emit: (event: NewEvent) => void, signal: AbortSignal) => Promise<void>;

const KEEPALIVE_MS = 15_000;

export function createRunnerServer({ eventsFile, launch }: { eventsFile: string; launch: Launch }): Server {
  const events: RunnerEvent[] = [];
  const listeners = new Set<(event: RunnerEvent) => void>();
  const state: RunnerState = { status: "idle", runId: null, sessionId: null, lastSeq: 0 };
  let current: AbortController | null = null; // идущий отрезок

  function apply(event: RunnerEvent): void {
    events.push(event);
    if (event.runId !== state.runId) state.sessionId = null;
    state.runId = event.runId;
    state.lastSeq = event.seq;
    if ("sessionId" in event) state.sessionId = event.sessionId;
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
    if (request.mode === "resume") state.sessionId = request.sessionId;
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
        await launch(request, emit, controller.signal);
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
