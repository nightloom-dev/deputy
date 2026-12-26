# Модуль night

- Владелец: naezo (см. OWNERS)
- Пути: `src/deputy/night.ts`, `src/deputy/night.test.ts`
- Контракты: своего нет, потребляет `contracts/runner.md`, `contracts/decide.md`, `contracts/sprites.md`, `contracts/db.md`
- Связанные ADR: ADR-0005, ADR-0006, ADR-0010
- Для карточки: `read: docs/spec/SPEC.md#4. Как, docs/spec/SPEC.md#7. Оркестратор, docs/architecture/contracts/runner.md#Контракт, docs/architecture/contracts/sprites.md#Контракт, docs/architecture/contracts/db.md#Контракт, docs/architecture/contracts/decide.md#Контракт` и нужные сценарии из AC-21 … AC-26

## Назначение

Цикл ночи, восстановление после сбоев и переделка. SPEC §14, A5 и A8.

## Публичный API

Начать ночь; продолжить незавершённое при старте; переделать решение. Эти функции зовёт `web`.

Для точки входа (`src/deputy/server.ts`): `makeKeepAwake()` из `night.ts` — настоящий keep-awake, его передают в
`makeNight` аргументом `keepAwake`.

## Зависит от

`src/contract.ts`; `decide`, `sprites`, `db`, HTTP-клиент runner, keep-awake и часы — аргументами.

## Заметки для воркера

- Режь на задачи: обычный цикл; сбои и восстановление; лимиты; переделка. Каждая — со своим набором AC.
- Порядок неизменен: запись `pending` → чекпоинт → решение → запись итога → `resume`. На нём держится восстановление.
- Таблица «Сбои» SPEC §7 — это список тестов. Поддельный runner умеет рвать соединение, падать и повторять события.
- При старте: решение `pending` без итога — решить заново и продолжить; итог есть, а `resume` не дошёл — отправить снова. На `409` смотри `/state`.
- Чекпоинт не создался — ночь идёт дальше, у решения нет `checkpoint_id`, причина сохранена.
- Лимиты ночи — `NightLimits`. В `limits` отрезка идёт остаток: из него вычтены `costUsd` и `turns` прошлых отрезков. Время вышло — `POST /stop`.
- Переделка: ответ владельца идёт в `resume` напрямую, без `decide()` (A-43). События форка читаем с номера `deferred` исходного решения, чужой `runId` пропускаем (A-41).
- Keep-awake: 15 минут, продление каждые 10, отпустить в конце — и при ошибке тоже.
- Таймеры в тестах подставные.
