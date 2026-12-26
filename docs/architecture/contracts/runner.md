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
  | { mode: "continue"; sessionId: string } // ADR-0025: ход оборвался до первой паузы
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
| `POST /stop` | `202`, прерывает ход, придёт `stopped`; ничего не идёт — `409` (ADR-0015) |
| `GET /events?after=N` | события после N, соединение держится; каждые 15 секунд — пустая строка |
| `GET /state` | текущий статус, ID сессии, последний номер события |

- Адрес с `deputy`: `http://runner--ИМЯ.sprite.internal/`, форк доступен так же, без новых грантов (SPEC §7).
- События дописываются в `/opt/deputy/data/events.jsonl`, путь задаётся при запуске, чтобы тесты писали во временную папку.
- `deferred` уходит после конца хода и `sync` (SPEC §6). `held` — без паузы, работа идёт дальше (SPEC §4).

## Добавлено (ADR-0015)

~~~ts
  | { type: "deferred"; …; costUsd: number; turns: number }
  | { type: "done"; …; turns: number }
  | { type: "slipped"; files: string[] }
  | { type: "stopped"; reason: "turns" | "budget" | "request"; costUsd: number; turns: number }
~~~

- `costUsd` и `turns` — за отрезок от `POST /run`, а не за ночь.
- `drift` — файл изменён мимо фильтра, Claude просят вернуть. `slipped` — к концу хода не вернул; уходит до `deferred`,
  `done`, `stopped` и `error` (ADR-0022), за отрезок не больше раза. Дальше это состояние считается принятым: второй раз о нём не сообщаем.
- `stopped` — вышел лимит отрезка или пришёл `POST /stop`. `error` — сбой, ночь может продолжиться.
- Запуск, который ждёт ответа после `deferred`, не считается идущим: `resume` на него — `202`.
- Лимит времени runner не знает: его считает `night` и зовёт `/stop`.
- A-41: файл событий форка начинается с событий исходной ночи. `after` — номер события `deferred`, чужой `runId` пропускаем.
- Внутри runner: `Classify` и `WatchContext` даёт `watch`, `DriftTracker` — `drift`. Подписи — `src/contract.ts`.

## Продолжение после перезапуска (ADR-0025)

- `resume` уже выполненного вызова — не ошибка: пустой ход `runner` сам продолжает текстом в том же отрезке.
- `continue` — `sessionId` есть, решений ещё не было. `night` шлёт его один раз за запуск (ADR-0019).
- Системный промпт — пресет и `append`, одинаковый во всех режимах.
