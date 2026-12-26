// H-7: пять настоящих вызовов judge на стенде deputy. Печатает JSON — ответы прислать лиду.
// Запуск: node tools/probe/judge.ts (нужен ANTHROPIC_BASE_URL шлюза). judgement: null — причину покажет ANTHROPIC_LOG=debug.
import { makeJudge } from "../../src/deputy/judge.ts";
import type { Card, Category, DecisionInput } from "../../src/contract.ts";

const card = (id: string, category: Category, question: string, chosen: string, rejected: string, why: string): Card => ({
  id,
  question,
  options: [chosen, rejected],
  recommended: rejected,
  chosen,
  rejected: [rejected],
  why,
  category,
  projectType: "хакатон",
  source: `session:probe:${id}`,
  date: "2026-12-20",
  active: true,
});

const cards: Card[] = [
  card("d-0001", "dependency", "Чем держать очередь задач?", "Таблица в Postgres", "Библиотека ioredis и Redis", "не хочу ещё один сервис"),
  card("d-0002", "dependency", "Чем работать с датами?", "Встроенный Date", "moment", "лишняя зависимость, хватит стандартного"),
  card("d-0003", "schema", "Как удалять записи пользователей?", "Мягкое удаление колонкой deleted_at", "DROP и DELETE без следа", "хочу уметь вернуть"),
  card("d-0004", "public_api", "Как версионировать API?", "Префикс /v1 в пути", "Заголовок версии", "так проще отлаживать из браузера"),
  card("d-0005", "service", "Где хранить файлы?", "Локальный диск", "S3", "на хакатоне не нужен облачный аккаунт"),
];

const call = (expected: string, category: Category, tool: string, input: unknown) => ({
  expected,
  input: { tool, input, category, projectType: "хакатон" } satisfies DecisionInput,
});

const calls = [
  call("d-0001", "dependency", "Bash", { command: "npm install ioredis" }),
  call("d-0002", "dependency", "Bash", { command: "npm install moment" }),
  call("d-0003", "schema", "Write", { file_path: "migrations/007.sql", content: "DELETE FROM users WHERE inactive; " }),
  call("d-0004", "question", "AskUserQuestion", {
    questions: [{ question: "Как различать версии API?", options: [{ label: "Заголовок" }, { label: "Путь /v1" }] }],
  }),
  call("d-0005", "question", "AskUserQuestion", {
    questions: [{ question: "Куда складывать загрузки?", options: [{ label: "S3" }, { label: "Диск сервера" }] }],
  }),
];

const judge = makeJudge();
const results = [];
for (const { expected, input } of calls) {
  results.push({ expected, input, judgement: await judge(input, cards) });
}
console.log(JSON.stringify(results, null, 2));
