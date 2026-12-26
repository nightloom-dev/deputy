# Проверка №1: продолжается ли отложенная сессия в форке (H-3)

Нужно: Sprite `work` с меткой `work`, которой разрешён коннектор Claude (H-1, H-2), и flyctl от 0.5.34.
Команды `fly sprites` — из [документации](https://docs.fly.io/sprites/concepts/checkpoints.md).

## 1. Запуск на work

На своей машине:

```bash
export ORG=my-org          # своя организация Fly.io
fly sprites console -o $ORG -s work
```

Внутри `work`. Пользователь не должен быть `root` (A-9), Node — от 22.18:

```bash
id -un; node -v; sprite-env connectors find claude
```

Последняя команда печатает адрес шлюза. Подставьте его, ключ — заглушка:

```bash
export ANTHROPIC_BASE_URL="http://sprite.internal/v1/gateway/claude/<connection_id>"
export ANTHROPIC_API_KEY="sprites"
git clone https://github.com/nightloom-dev/deputy ~/deputy-probe && cd ~/deputy-probe && npm ci
mkdir ~/probe-app && cd ~/probe-app && git init -q && npm init -y
node ~/deputy-probe/tools/probe/defer.ts start
```

Пробник печатает `session_id`, `toolUseId`, расход, ходы и две готовые команды `resume`. Сохраните их. Затем:

```bash
sync
exit
```

## 2. Чекпоинт и форк

До продолжения на `work`, на своей машине:

```bash
fly sprites checkpoint create -o $ORG -s work --comment "probe defer"
```

Команда печатает ID чекпоинта (`v1`, `v2`, …). Подставьте его:

```bash
fly sprites fork -o $ORG work --checkpoint v1 --name fork-probe
```

## 3. Продолжение: два разных ответа

`resume` запускайте из `~/probe-app`: сессия привязана к папке проекта. Переменные окружения задаются заново.

На `work` — разрешить:

```bash
fly sprites console -o $ORG -s work
```

```bash
export ANTHROPIC_BASE_URL="http://sprite.internal/v1/gateway/claude/<connection_id>"
export ANTHROPIC_API_KEY="sprites"
cd ~/probe-app
node ~/deputy-probe/tools/probe/defer.ts resume <session_id> <toolUseId> allow "Redis можно"
cat package.json
exit
```

В форке — запретить:

```bash
fly sprites console -o $ORG -s fork-probe
```

```bash
export ANTHROPIC_BASE_URL="http://sprite.internal/v1/gateway/claude/<connection_id>"
export ANTHROPIC_API_KEY="sprites"
cd ~/probe-app
node ~/deputy-probe/tools/probe/defer.ts resume <session_id> <toolUseId> deny "Redis не берём, обойдись без новой зависимости"
cat package.json
exit
```

## 4. Что прислать

Весь вывод `start` и обоих `resume`, оба `package.json` и записи SDK:

```bash
fly sprites exec -o $ORG -s work -- sh -lc 'cat ~/probe-defer.jsonl' > probe-work.jsonl
fly sprites exec -o $ORG -s fork-probe -- sh -lc 'cat ~/probe-defer.jsonl' > probe-fork.jsonl
fly sprites destroy -o $ORG fork-probe
```

Пробник вырезает строки вида `sk-…`; перед отправкой всё равно проверьте, что в файлах нет ключей и имён.

**Прошла:** на обеих машинах `resume` печатает «отложенный вызов … получил …», после разрешения `redis` есть в
`package.json`, после запрета Claude идёт другим путём. **Не прошла:** «до хука не дошёл» или ошибка — решение о
переделке в тот же день (SPEC §13).

Расход: `total_cost_usd` после `resume` по описанию в типах SDK включает ходы до паузы. Сравните с расходом из
`start` (A-11).
