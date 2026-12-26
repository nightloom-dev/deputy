# Модуль runner

- Владелец: naezo (см. OWNERS)
- Пути: `src/runner/server.ts`, `src/runner/server.test.ts`
- Контракты: `contracts/runner.md`, `contracts/common.md`
- Связанные ADR: ADR-0005, ADR-0006, ADR-0008, ADR-0022
- Для карточки: `read: docs/spec/SPEC.md#6. Runner, docs/spec/SPEC.md#4. Как, docs/architecture/contracts/common.md#Контракт, docs/spec/ACCEPTANCE.md#AC-17, docs/spec/ACCEPTANCE.md#AC-18, docs/spec/ACCEPTANCE.md#AC-19`

## Назначение

HTTP-сервис на `work`: запускает Claude Code через Agent SDK, останавливает его на решении и продолжает с ответом. SPEC §14, A3.

## Публичный API

`POST /run`, `GET /events?after=N`, `GET /state`, порт 8090. Для `eval` — та же функция запуска без HTTP.

Процесс — `node src/runner/server.ts`. Окружение, всё необязательное: `DEPUTY_PROJECT_DIR` — папка проекта под git
(по умолчанию `~/project`), `DEPUTY_EVENTS_FILE` (по умолчанию `/opt/deputy/data/events.jsonl`), `DEPUTY_RUNNER_PORT`
(по умолчанию 8090). Для `eval` с настоящим watch — `makeProjectLaunch`.

## Зависит от

`src/contract.ts`, `watch`, `drift`, `@anthropic-ai/claude-agent-sdk`. `query` и путь к файлу событий приходят аргументом.

## Заметки для воркера

- Настоящего Claude у тебя нет. Тесты — на поддельном `query`, который отдаёт записанный поток; живой поток пришлёт человек (H-3, H-6).
- Параметры запуска — таблица SPEC §6, все до одного. Режим разрешений при продолжении передаём заново: он не восстанавливается.
- Продолжение — ID сессии и **пустой** генератор. Любой текст Claude примет за реплику и отложенный вызов не выполнит.
- Порядок: конец хода → `sync` → запись `deferred` в файл → отправка. Иначе сессия не попадёт в чекпоинт.
- Ответ хранится вместе с `toolUseId` и действует один раз. Совпала команда, но другой `toolUseId` — новое решение.
- `irreversible` хук отклоняет сам, без `defer`: событие `held`, работа идёт дальше.
- Первую пустую строку в `/events` отправляй сразу: на первый байт у Sprite 100 секунд (hackathon §5).
- После перезапуска состояние восстанавливается из `events.jsonl`. В форке там события исходной ночи (A-41).
- Режим `bypassPermissions` может не работать под root (A-9).
