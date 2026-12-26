# Контракт: runner

Поставщик `runner` (машина `work`). Потребители: `night`, `eval`. SPEC §5 — дословно, §6 — маршруты.

~~~ts
// deputy отправляет в runner: POST /run
type RunRequest = {
  runId: string;
  rules: Rules;
  limits: { maxTurns: number; maxBudgetUsd: number };
} & (
  | { mode: "start"; prompt: string }
  | { mode: "resume"; sessionId: string; toolUseId: string; verdict: Verdict }
);

// runner отдаёт в deputy: GET /events?after=N, одна строка JSON на событие
type RunnerEvent = { seq: number; ts: string; runId: string } & (
  | { type: "started"; sessionId: string }
  | { type: "progress"; text: string }
  | { type: "deferred"; sessionId: string; toolUseId: string;
      tool: string; input: unknown; category: Category }
  | { type: "held"; tool: string; input: unknown; reason: string }
  | { type: "drift"; files: string[] }
  | { type: "done"; result: string; costUsd: number }
  | { type: "error"; message: string }
);
~~~

## HTTP, порт 8090, без публичного адреса

| Запрос | Ответ |
| --- | --- |
| `POST /run` | `202`; запуск уже идёт — `409` |
| `GET /events?after=N` | события после N, соединение держится; каждые 15 секунд — пустая строка |
| `GET /state` | текущий статус, ID сессии, последний номер события |

- Адрес с `deputy`: `http://runner--ИМЯ.sprite.internal/`, форк доступен так же, без новых грантов (SPEC §7).
- События дописываются в `/opt/deputy/data/events.jsonl`, путь задаётся при запуске, чтобы тесты писали во временную папку.
- `deferred` уходит после конца хода и `sync` (SPEC §6). `held` — без паузы, работа идёт дальше (SPEC §4).

## Уточнения (в ТЗ нет, решает лид до заморозки)

- Запуск, который ждёт ответа после `deferred`, не считается идущим: `resume` на него — `202`, а не `409`.
- A-24: `drift` сообщает, что файл изменён мимо фильтра, но не говорит, остался ли он таким к концу хода. Нужен признак
  или второе событие, иначе «проскочило» в отчёт не вывести.
- A-25: `deferred` не несёт расхода, поэтому остаток бюджета до `done` неизвестен. Нет лимита времени и команды «стоп».
- A-41: файл событий форка начинается с событий исходной ночи. `after` — номер события `deferred`, чужой `runId` пропускаем.
