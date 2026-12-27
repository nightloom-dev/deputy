# Архитектура deputy

> Основа — SPEC §3. Расхождение с кодом разбирает `arch-auditor`. Решения — в `adr/`, здесь только итог.

## Машины

| Sprite | Метка | Что на нём | К чему есть доступ |
| --- | --- | --- | --- |
| `deputy` | `deputy` | цикл ночи, решения, SQLite, страницы | сервис `runner` на `work`, чекпоинт и форк `work`, коннектор Claude |
| `work` | `work` | runner, Claude Code, проект, Postgres | коннектор Claude |
| `fork-…` | `work`, копируется при форке | вторая версия `work` | то же, что у `work` |

Больше трёх Sprites на Free нельзя (SPEC §12), поэтому форк один. Обратного доступа с `work` на `deputy` нет (ADR-0005).

## Стек

TypeScript на Node 24, `.ts` запускается напрямую, без сборки. Зависимости: `@anthropic-ai/claude-agent-sdk` (от 0.3.339),
`@anthropic-ai/sdk`, `zod`. HTTP — `node:http`, база — `node:sqlite`, тесты — `node:test`, страницы — HTML с сервера.
На `work` нужен Claude Code от 2.1.349, для стенда — flyctl от 0.5.34. Версии фиксирует `package-lock.json`. ADR-0003.

## Модули

| Модуль | Назначение | Файлы | Где работает | SPEC §14 |
| --- | --- | --- | --- | --- |
| `runner` | HTTP-сервис, запуск Claude Code, хук с `defer` и ответом | `src/runner/server.ts` | `work` | A3 |
| `watch` | что считать решением | `src/runner/watch.ts` | `work` | A4 |
| `drift` | сверка git после шага | `src/runner/drift.ts` | `work` | A6 |
| `night` | цикл ночи, восстановление, переделка | `src/deputy/night.ts` | `deputy` | A5, A8 |
| `sprites` | чекпоинт, форк, удаление | `src/deputy/sprites.ts` | `deputy` | A5, A8 |
| `judge` | запрос к модели | `src/deputy/judge.ts` | `deputy` | B4 |
| `decide` | правила решения | `src/deputy/decide.ts` | `deputy` | B5 |
| `db` | SQLite: карточки, запуски, журнал | `src/deputy/db.ts` | `deputy` | B3 |
| `web` | закрытые и публичные страницы, `/try` | `src/deputy/server.ts`, `src/deputy/pages/` | `deputy` | B3, B6–B8, B10 |
| `cards` | импорт карточек, вырезание секретов | `tools/import-cards.ts`, `src/redact.ts` | машина владельца, `deputy` | B1, B2 |
| `provision` | создание Sprites и доступов, пробники | `tools/provision.sh`, `tools/probe/` | машина владельца | A1, A2 |
| `demo` | приложение для демо с Postgres | `demo-app/` | `work` | A7 |
| `eval` | запуск четырёх режимов | `eval/run.ts` | машина владельца | A9 |
| `tasks` | пять задач с проверками | `eval/tasks/` | машина владельца | B9 |

Точные пути — `OWNERS`, описание — `docs/modules/<модуль>.md`. Список файлов — из SPEC §3, кроме трёх отличий: `tools/`
вместо `scripts/` (A-29), отдельный `src/redact.ts` (A-31) и каталог `src/deputy/pages/`: иначе пять задач `web` спорят за
один файл.

## Границы и направления

```
        deputy                                    work / fork-…
web ──> night ──HTTP: /run, /events, /state──> runner ──> watch, drift
         │  └──> sprites ──> чекпоинт и форк work
         ├──> decide <── judge ──> коннектор Claude
         └──> db                                  runner ──> Claude Code ──> коннектор Claude
eval ──> runner, decide, judge, pages/results.ts   напрямую, без Sprites
все ──> src/contract.ts
```

- `src/runner/` и `src/deputy/` не импортируют друг друга: это разные машины. Общее — только `src/contract.ts` и `src/redact.ts`.
- `watch` и `decide` чистые: без сети и часов. Что им нужно (файлы под git, карточки, ответ модели, время), приходит аргументом.
- Всё, что ходит наружу, — SDK, Sprites, модель, таймеры — передаётся при создании. Поэтому тесты идут на заглушках.
- Собирают модули вместе только `src/runner/server.ts`, `src/deputy/server.ts` и `eval/run.ts`.
- `@anthropic-ai/claude-agent-sdk` — только в `runner`, `eval` и пробнике, `@anthropic-ai/sdk` — только в `judge`.

## Общие файлы

Меняет только лид, до старта параллельной работы: `src/contract.ts`, `package.json` и lock-файл, конфиги проверок
(ADR-0004), `fixtures/night.jsonl` и заглушка `decide()`, `README.md`. Все зависимости из `deps.allow` ставятся разом в M0,
чтобы ветки не спорили за lock-файл. Записанные ответы стенда — `fixtures/<источник>/`: их присылает человек.

## Что идёт параллельно

| Волна | Модули | Ждёт |
| --- | --- | --- |
| 1 | пробник `defer`, `provision`, `runner`, `watch`, `decide`, `db`, `cards`, каркас `web` | каркас и контракт (лид, первая задача) |
| 2 | `judge`, `night`, `sprites`, `drift`, `demo`, `tasks`, отчёт и форма `web` | контракт и заглушки; `sprites` — ещё проверку №3 (H-4) |
| 3 | переделка, `eval`, `/try`, README | волну 2; переделка — ещё проверку №1 (H-3) |

`watch`, `decide`, `drift` и `tasks` не ждут никого, кроме контракта: ими заполняют свободные слоты, не дожидаясь их дня.

## Потоки данных

### Ночь (SPEC §4)

1. `POST /runs` на `admin` → `night` берёт keep-awake на 15 минут, продлевает каждые 10, отправляет `POST /run`.
2. `runner` запускает Claude Code, пишет события в файл; `night` держит открытым `GET /events`.
3. Claude вызывает инструмент → `watch`. Не решение — проходит. Необратимое — сразу отказ «отложено до владельца», событие
   `held`. Решение — `defer`, конец хода, `sync`, событие `deferred`.
4. `night`: запись `pending` → чекпоинт с тем же ID → `decide` → запись итога → `POST /run` с `resume` и ответом.
5. Хук срабатывает на том же вызове и возвращает ответ. Так до `done` или лимита; потом keep-awake отпускается.

### Решение (SPEC §8)

Вызов без доводов Claude и активные карточки → `judge` → совпадения → `decide`: отбросить недействительные, взвесить, пройти
семь правил сверху вниз → `Verdict` и текст для Claude, собранный кодом.

### Переделка (SPEC §4)

Причина владельца → новая карточка → форк из чекпоинта решения → `resume` той же сессии на форке с новым ответом → обычный
цикл. Новый запуск связан с исходным, в отчёте две ссылки.

### Карточки (SPEC §9)

Логи на машине владельца, только проекты из `--include` → отказы и ответы → вырезание секретов → `claude -p` формулирует
вопрос и категорию → `cards.json` → владелец удаляет лишнее → `--push` → `POST /cards/import`.

### Публичная страница (SPEC §10)

Ночи с `public = 1` → `src/redact.ts` → HTML. `/try`: один из пяти готовых вызовов → живое решение в пределах лимита, дальше
сохранённый ответ.

## Порты, файлы и окружение

| Что | Где |
| --- | --- |
| `runner` — 8090, без публичного адреса | `work` |
| `admin` — 8081, вход через Fly.io; `http` — 8080, публичный | `deputy` |
| `/opt/deputy` — runner, `/opt/deputy/data/events.jsonl` — события | `work` |
| `ANTHROPIC_BASE_URL` — адрес шлюза, вместо ключа заглушка (ADR-0011) | обе машины |
| `DEPUTY_URL` (адрес `admin`), `DEPUTY_TOKEN` (токен организации) — для `import-cards --push` | машина владельца |
| `DEPUTY_APP_URL` — шаблон адреса приложения с `{sprite}`, ставит `provision.sh` (A-63) | `deputy` |
| `DEPUTY_MODEL` — модель решений, по умолчанию `claude-opus-5-6` | `deputy` |

Ключей в окружении нет. Адрес шлюза с `connection_id`, путь к базе и порты в тестах — тоже через окружение.

## Проверки и запуск

- `scripts/verify --fast` локально, полный — в CI. Первая задача M0 перенастраивает их под этот стек: ADR-0004.
- Живых запросов в тестах нет: ни к модели, ни к Sprites. Записанные ответы — в `fixtures/`.
- Postgres для `demo-app/` поднимает CI.
- Что доказывает только стенд — `docs/state/MILESTONES.md`, «Шаги человека по дням».
