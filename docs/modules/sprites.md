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
Отказ платформы вызов отдаёт как `PlatformError(status, code)`; занятый ID чекпоинта — код `checkpoint_exists`.

## Зависит от

Вызов платформы — аргументом.

## Заметки для воркера

- Как вызвать действие изнутри Sprite, документация не показывает (SPEC §7). Без ответа проверки №3 (H-4) пишем повторы, коды ошибок и заглушку; сам вызов — отдельной задачей, когда человек пришлёт вывод `sprite-env help`.
- Повторяем только `409 fork_source_busy`, `429`, `503 storage_busy`: с паузой, до пяти раз.
- ID чекпоинта — ID решения. Повтор после обрыва мог уже создать чекпоинт: «такой ID есть» на нашем же решении — успех.
- `destroy` — только для форков. Имя `work` и `deputy` функция отвергает.
- Запасной путь — ограниченный токен. Он не должен попасть в лог, ответ страницы или репозиторий (A-28).
