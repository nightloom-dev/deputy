# Контракт: sprites

Поставщик `sprites`. Потребитель: `night`. SPEC §7: три функции.

~~~ts
type Sprites = {
  checkpoint: (sprite: string, id: string) => Promise<void>;
  fork: (sprite: string, checkpointId: string, name: string) => Promise<void>;
  destroy: (sprite: string) => Promise<void>;
};
~~~

После пяти неудачных повторов промис отклоняется, `message` — причина: `night` пишет её в `checkpoint_error`. Токен не
нужен: хватает грантов (A-3, H-4).

## Вызов платформы

HTTP через unix-сокет `/.sprite/api.sock`, тело и ответ — JSON. Снято на стенде 27.12 (deputy-8e7.16).

| Действие | Запрос | Успех |
|---|---|---|
| чекпоинт | `POST /v1/sprites/<sprite>/control/checkpoint` `{"id":"<id>"}` | 200, `id`, `checkpoint_id`, `drives` |
| форк | `POST /v1/sprites/<sprite>/control/fork` `{"id":"<checkpointId>","new_sprite_name":"<name>"}` | 200, `sprite.name` |
| удаление | `POST /v1/sprites/<sprite>/control/destroy` | 200, `{"status":"deleting"}`; повтор — тоже 200 |

Ошибка — `{"error":{"code","message","details","request_id"}}`:

- `409 checkpoint_already_exists` — ID занят. ID равен ID решения, значит чекпоинт наш: это успех.
- `404 checkpoint_not_found` — форк с чекпоинта, которого нет.
- `402 free_plan_limit` — на бесплатном тарифе не больше трёх Sprite: `work`, `deputy` и один форк. Не повторяем.

## Правила (SPEC §7)

- ID чекпоинта равен ID решения. Повторно использовать ID нельзя.
  Свой ID принимает HTTP API (поле `id`); `fly sprites checkpoint create` всегда называет чекпоинты `v1`, `v2`.
- Хранятся последние 100 чекпоинтов, создавать можно до 30 в минуту.
- `409 fork_source_busy`, `429` и `503 storage_busy` повторяем с паузой, до пяти раз. Другие ошибки — сразу наверх.
- Форк создаётся остановленным и просыпается от первого запроса. Адреса его сервисов закрыты.
- Метки копируются: runner форка доступен по `http://runner--ИМЯ.sprite.internal/` без новых грантов.
- Основной способ — гранты от метки `deputy` к метке `work`: `sprite.checkpoint`, `sprite.fork`, `sprite.start`,
  `sprite.destroy`. Запасной по SPEC — ограниченный токен с этими действиями и `create` — не понадобился.
- Лимит расходов форк не наследует, а ставить его может только администратор организации: `sprites` его не трогает (A-62).
