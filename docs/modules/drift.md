# Модуль drift

- Владелец: naezo (см. OWNERS)
- Пути: `src/runner/drift.ts`, `src/runner/drift.test.ts`
- Контракты: `contracts/runner.md`
- Связанные ADR: ADR-0009
- Для карточки: `read: docs/spec/SPEC.md#6. Runner, docs/architecture/contracts/runner.md#Контракт, docs/spec/ACCEPTANCE.md#AC-20`

## Назначение

После каждого `Bash` сверяет файлы из таблицы SPEC §6 с последним разрешённым состоянием. SPEC §14, A6.

## Публичный API

`makeDrift(cwd, rules)` → `DriftTracker` из `src/contract.ts`: `changed()` и `accept(paths?)`.

## Зависит от

`src/contract.ts`, команда `git`. Папка проекта приходит аргументом.

## Заметки для воркера

- Тест — на настоящем git-репозитории во временной папке: правка через `sed`, удаление скриптом, новый файл миграции.
- Разрешённое решение обновляет состояние. Иначе одобренная правка на следующем шаге станет «проскочившей».
- Сверяем рабочее дерево, а не коммиты: Claude может закоммитить изменение сам.
- `drift` сам ничего не откатывает: текст требования получает Claude.
- `accept()` без путей не принимает уже найденное `changed()`: иначе соседнее решение узаконит чужую правку.
- `drift` и `slipped` отправляет `runner` (ADR-0015, ADR-0022).
- `package.json` и `Cargo.toml` — только разделы зависимостей, как в `watch`.
