# Контракт: sprites

Поставщик `sprites`. Потребитель: `night`. SPEC §7: три функции.

~~~ts
type Sprites = {
  checkpoint: (sprite: string, id: string) => Promise<void>;
  fork: (sprite: string, checkpointId: string, name: string) => Promise<void>;
  destroy: (sprite: string) => Promise<void>;
};
~~~

После пяти неудачных повторов промис отклоняется, `message` — причина: `night` пишет её в `checkpoint_error`. Способ
вызова платформы — после проверки №3 (A-3).

## Правила (SPEC §7)

- ID чекпоинта равен ID решения. Повторно использовать ID нельзя.
  Свой ID принимает HTTP API (поле `id`); `fly sprites checkpoint create` всегда называет чекпоинты `v1`, `v2`.
- Хранятся последние 100 чекпоинтов, создавать можно до 30 в минуту.
- `409 fork_source_busy`, `429` и `503 storage_busy` повторяем с паузой, до пяти раз. Другие ошибки — сразу наверх.
- Форк создаётся остановленным и просыпается от первого запроса. Адреса его сервисов закрыты.
- Метки копируются: runner форка доступен по `http://runner--ИМЯ.sprite.internal/` без новых грантов.
- Основной способ — гранты от метки `deputy` к метке `work`: `sprite.checkpoint`, `sprite.fork`, `sprite.start`,
  `sprite.destroy`. Запасной — ограниченный токен с этими действиями и `create`.
- Лимит расходов форк не наследует, а ставить его может только администратор организации: `sprites` его не трогает (A-62).
