# Модуль sprites

- Владелец: naezo (см. OWNERS)
- Пути: `src/deputy/sprites.ts`, `src/deputy/sprites.test.ts`
- Контракты: `contracts/sprites.md`
- Связанные ADR: ADR-0005, ADR-0010
- Для карточки: `read: docs/spec/SPEC.md#7. Оркестратор, docs/spec/sources/hackathon.md#5. Sprites, docs/spec/ACCEPTANCE.md#AC-24`

## Назначение

Три действия с машиной `work`: чекпоинт, форк, удаление. SPEC §14, часть A5 и A8.

## Публичный API

`makeSprites(call, sleep)` → `checkpoint(sprite, id)`, `fork(sprite, checkpointId, name)`, `destroy(sprite)`.
`platformCall(socketPath?)` — настоящий вызов через unix-сокет платформы, таймаут запроса 60 с.
Отказ платформы вызов отдаёт как `PlatformError(status, code)`; занятый ID чекпоинта — код `checkpoint_already_exists`.

## Зависит от

`makeSprites` получает вызов платформы аргументом; его собирает `main()` из `platformCall()`.

## Заметки для воркера

- Запросы, ответы и коды ошибок — `contracts/sprites.md`, снято на стенде в H-4. Настоящего сокета в тестах нет: тест — на своём `node:http` сервере на unix-сокете.
- Повторяем только `409 fork_source_busy`, `429`, `503 storage_busy`: с паузой, до пяти раз.
- ID чекпоинта — ID решения. Повтор после обрыва мог уже создать чекпоинт: «такой ID есть» на нашем же решении — успех.
- `destroy` — только для форков. Имя `work` и `deputy` функция отвергает.
- Токена нет и не нужно: гранты работают (A-3). В текст ошибки — статус и код, без `message` и `details` платформы: там бывает имя организации.
