// Драйвер общей точки (H-6): ночь вместо deputy — старт, ответ заглушки на каждый deferred, до done. README.md, H-6.
import { fileURLToPath } from "node:url";
import { RunnerEventSchema, type RunnerEvent, type RunRequest, type Verdict } from "../../src/contract.ts";

const RUNNER = "http://runner--work.sprite.internal/";
const RULES = { apiPaths: [], schemaPaths: ["migrations"], projectType: "хакатон" };
const LIMITS = { maxTurns: 30, maxBudgetUsd: 1 }; // на отрезок
const RETRIES = 5; // подряд, без единой строки из потока

/** Заглушка из SPEC §5: всё со словом redis — deny, остальное allow. */
function stub(tool: string, input: unknown): Verdict {
  return /redis/i.test(`${tool} ${JSON.stringify(input)}`)
    ? { kind: "deny", reason: "Redis не берём: сделай на Postgres, без новой зависимости" }
    : { kind: "allow", reason: "Можно" };
}

type Deps = { url: string; runId: string; print: (line: string) => void; retryMs: number };

/** Целая строка не по контракту: повтор вернёт ту же строку. */
class BadLine extends Error {}

function parse(line: string): RunnerEvent {
  try {
    return RunnerEventSchema.parse(JSON.parse(line));
  } catch (error) {
    throw new BadLine(`Событие не по контракту: ${line}\n${error instanceof Error ? error.message : String(error)}`);
  }
}

/** События после 0; сбой сети или обрыв потока — переподключение с последнего номера. */
async function* follow({ url, retryMs }: Deps): AsyncGenerator<{ line: string; event: RunnerEvent }> {
  let after = 0;
  for (let failures = 0; failures <= RETRIES; failures++) {
    try {
      const response = await fetch(new URL(`events?after=${after}`, url));
      if (!response.ok || !response.body) throw new Error(`GET /events: ${response.status}`);
      let tail = "";
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        const lines = (tail + chunk).split("\n");
        tail = lines.pop() ?? "";
        for (const line of lines) {
          failures = 0;
          if (!line) continue;
          const event = parse(line);
          after = event.seq;
          yield { line, event };
        }
      }
    } catch (error) {
      if (error instanceof BadLine || failures === RETRIES) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, retryMs));
  }
  throw new Error("Поток событий закрывается без новых строк");
}

async function post(url: string, body: RunRequest): Promise<void> {
  const response = await fetch(new URL("run", url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.status !== 202) throw new Error(`POST /run: ${response.status} ${await response.text()}`);
}

/** Печатает события запуска строками JSON. Код выхода: 0 — дошли до done, 1 — stopped или error. */
export async function drive(prompt: string, deps: Deps): Promise<number> {
  const { url, runId, print } = deps;
  const base = { runId, rules: RULES, limits: LIMITS };
  let costUsd = 0;
  await post(url, { ...base, mode: "start", prompt });
  for await (const { line, event } of follow(deps)) {
    if (event.runId !== runId) continue;
    print(line);
    if (event.type === "error") return 1;
    if (event.type !== "deferred" && event.type !== "done" && event.type !== "stopped") continue;
    costUsd += event.costUsd;
    if (event.type !== "deferred") {
      print(`${event.type}: расход всех отрезков $${costUsd.toFixed(4)}`);
      return event.type === "done" ? 0 : 1;
    }
    const verdict = stub(event.tool, event.input);
    print(`ответ на ${event.toolUseId}: ${verdict.kind}`);
    await post(url, { ...base, mode: "resume", sessionId: event.sessionId, toolUseId: event.toolUseId, verdict });
  }
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [prompt, url = RUNNER] = process.argv.slice(2);
  try {
    if (!prompt) throw new Error('Запуск: node drive.ts "задача" [адрес runner]');
    process.exitCode = await drive(prompt, { url, runId: `probe-${Date.now()}`, print: console.log, retryMs: 2000 });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
