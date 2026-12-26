# Контракт: db

Поставщик `db`. Потребители: `night`, `web`, `decide` (карточки через аргумент). SPEC §10. База — SQLite на `deputy`.

| Таблица | Поля |
| --- | --- |
| `cards` | Поля `Card`, `source` уникальный |
| `runs` | `id`, `sprite`, `parent_run_id`, `redo_decision_id`, `session_id`, `task`, `status`, `started_at`, `finished_at`, `last_seq`, `cost_usd`, `app_url`, `public` |
| `decisions` | `id`, `run_id`, `tool_use_id`, `category`, `tool`, `input_json`, `summary`, `status`, `verdict_json`, `basis`, `card_ids`, `needs_owner`, `checkpoint_id`, `pause_ms`, `created_at`, `owner_verdict`, `owner_reason` |

## Правила

- Записи о решениях не удаляются и не переписываются. Меняются только `status` и поля владельца (SPEC §10). Поля итога —
  `verdict_json`, `basis`, `card_ids`, `needs_owner`, `summary`, `checkpoint_id`, `pause_ms` — заполняются один раз, из
  пустого (A-22). Второй раз — ошибка.
- `id` решения и есть ID чекпоинта (SPEC §7). `checkpoint_id` пустой — чекпоинта нет, «Переделать» выключена.
- Отложенные и проскочившие действия лежат в `decisions`; `tool_use_id` и `checkpoint_id` у них пустые (A-51).
- Переделка — новая строка `runs` с `parent_run_id` и `redo_decision_id`.

## Добавлено (ADR-0015)

- `runs`: `rules_json`, `limits_json` (`NightLimits`) — без них после перезапуска не собрать `resume`; `stop_reason` —
  `turns`, `budget`, `time` или текст сбоя.
- `runs.continued` (ADR-0019) — ход после перезапуска `work` уже продолжали. Ставится до `POST /run`, назад не снимается.
- `decisions`: `checkpoint_error` — почему чекпоинта нет.
- Четвёртая таблица `try_log`: `id`, `call_id`, `address_hash`, `created_at`, `response_json`. Для лимитов `/try` и
  сохранённых ответов. Адрес только хэшем.
- `last_seq` обновляется в одной транзакции с обработкой события: иначе после перезапуска оно потеряется или обработается
  дважды.
- Статусы:
  - `runs.status`: `running`, `done`, `failed`, `stopped`;
  - `decisions.status`: `pending`, `decided`, `held` (отложено), `slipped` (проскочило);
  - `owner_verdict`: `agree`, `redo` или пусто.
- Тип базы экспортирует `src/deputy/db.ts`. Открывается по пути или в памяти (`:memory:`).
