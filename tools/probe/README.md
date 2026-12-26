# Проверка №1: продолжается ли отложенная сессия в форке (H-3)

Нужно: коннектор Claude, доступный всем машинам организации (H-1), Sprite `work` (H-2) и flyctl от 0.5.34.
Команды `fly sprites` — из [документации](https://docs.fly.io/sprites/concepts/checkpoints.md).

## 1. Запуск на work

На своей машине:

```bash
export ORG=my-org          # своя организация Fly.io
fly sprites console -o $ORG -s work
```

Внутри `work`. Пользователь не должен быть `root` (A-9), Node — от 22.18:

```bash
id -un; node -v; sprite-env connectors find anthropic
```

В ответе последней команды должно быть `match: connected`, адрес шлюза — в `connector.gateway_base_url`.
`restricted` — коннектору не дан доступ (H-1, Allow all sprites). Подставьте адрес, ключ — заглушка:

```bash
export ANTHROPIC_BASE_URL="http://sprite.internal/v1/gateway/anthropic/<connection_id>"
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
export ANTHROPIC_BASE_URL="http://sprite.internal/v1/gateway/anthropic/<connection_id>"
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
export ANTHROPIC_BASE_URL="http://sprite.internal/v1/gateway/anthropic/<connection_id>"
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

# Проверки №2–7 на стенде (H-4)

Нужно: стенд из `tools/provision.sh`, `runner` из `main` поднят на `work` (№2, №3 и №6 идут и без него),
`ORG` задан, как выше. Присылайте вывод команд целиком, без ключей и имён. Команды не из этого репо — из
[документации](https://docs.fly.io/llms.txt); на настоящем стенде они ещё не запускались.

## №2. Claude Code через коннектор (и A-18)

На `work` (`fly sprites console -o $ORG -s work`):

```bash
export ANTHROPIC_BASE_URL="http://sprite.internal/v1/gateway/anthropic/<connection_id>"
export ANTHROPIC_API_KEY="sprites"
claude -p "Ответь одним словом: ок"
claude --version
curl -sS -i "$ANTHROPIC_BASE_URL/v1/models" -H "x-api-key: sprites" -H "anthropic-version: 2023-06-01"
```

Прислать: ответ `claude`, версию, статус и тело `curl` (A-18: шлюз принимает заглушку).

## №3. Чекпоинт и форк изнутри deputy

После грантов, на `deputy` (`fly sprites console -o $ORG -s deputy`):

```bash
sprite-env help
sprite-env discover
```

Прислать: оба вывода целиком.

## №4. Переживает ли runner чекпоинт

На `deputy` открыть поток и не закрывать (пустые строки — раз в 15 секунд; лучше во время запуска из H-6):

```bash
curl -sS -N "http://runner--work.sprite.internal/events?after=0" |
  while IFS= read -r line; do echo "$(date -u +%T) $line"; done
```

Пока он открыт, на своей машине:

```bash
date -u +%T; fly sprites checkpoint create -o $ORG -s work --comment "probe stream"; date -u +%T
```

Затем на `deputy` во втором окне: `curl -sS http://runner--work.sprite.internal/state`.

Прислать: вывод потока с временем, два времени чекпоинта, `state`; оборвался ли поток.

## №5. Postgres после форка (и A-17)

На `work`:

```bash
sudo apt-get update && sudo apt-get install -y postgresql
sudo -u postgres psql -c "create table probe as select generate_series(1,1000) as n" -c "select count(*) from probe"
```

На своей машине (вместо `v1` — ID, который напечатала первая команда):

```bash
fly sprites checkpoint create -o $ORG -s work --comment "probe postgres"
fly sprites fork -o $ORG work --checkpoint v1 --name fork-probe
fly sprites exec -o $ORG -s fork-probe -- sudo -u postgres psql -c "select count(*) from probe"
fly sprites exec -o $ORG -s fork-probe -- sh -lc 'systemctl is-active postgresql; sprite-env service list'
fly sprites services status -o $ORG deputy http
fly sprites services status -o $ORG deputy admin
```

И на `deputy`: `curl -sS http://runner--fork-probe.sprite.internal/state`. Если грант по метке на форк не
распространился, пришлите ошибку. Потом: `fly sprites destroy -o $ORG --wait --yes fork-probe`.

Прислать: число строк до и после, вывод всех команд: поднялись ли Postgres и `runner` в форке сами, а `http` и
`admin` на `deputy` — от одного процесса.

## №6. Пауза, чекпоинт, форк, пробуждение

Пока на `work` ничего не идёт. Пауза здесь — `suspend` Sprite. Повторить пять раз, подставляя ID из чекпоинта:

```bash
time fly sprites stop --suspend -o $ORG work
time fly sprites exec -o $ORG -s work -- true
time fly sprites checkpoint create -o $ORG -s work --comment "замер"
time fly sprites fork -o $ORG work --checkpoint v1 --name fork-time
fly sprites destroy -o $ORG --wait --yes fork-time
```

Прислать: 20 значений `real` по порядку: пауза, пробуждение, чекпоинт, форк — по пять.

## №7. Версия Node и версии стенда (A-9, A-10)

```bash
fly version
for s in work deputy; do fly sprites exec -o $ORG -s $s -- sh -lc 'id -un; node -v; /usr/bin/node -v'; done
fly sprites exec -o $ORG -s work -- sh -lc 'claude --version; ps -o user= -p "$(pgrep -n -f "[s]rc/runner/server.ts")"'
fly sprites exec -o $ORG -s work -- node -p 'require("/opt/deputy/node_modules/@anthropic-ai/claude-agent-sdk/package.json").version'
```

Прислать: всё. `runner` должен работать не под `root` (A-9); Claude Code — от 2.1.349, Agent SDK — от 0.3.339,
flyctl — от 0.5.34 (A-10).
Скобки в шаблоне `[s]rc/…` нужны, чтобы `pgrep` не нашёл сам `sh`; пустой вывод или ошибка `ps` — `runner` не
запущен, проверка не пройдена.

## AC-27. Границы машин

На `work`; оба запроса должны не пройти:

```bash
curl -sS -i -m 10 http://http--deputy.sprite.internal/
curl -sS -i -m 10 http://admin--deputy.sprite.internal/
```

На обеих машинах — окружение консоли, а на `work` и `deputy` ещё и окружение процессов сервисов:

```bash
env
sudo cat /proc/"$(pgrep -n -f src/runner/server.ts)"/environ | tr '\0' '\n'     # work
sudo cat /proc/"$(pgrep -n -f src/deputy/server.ts)"/environ | tr '\0' '\n'     # deputy
```

Прислать: вывод. Там должны быть только адрес шлюза и заглушка `sprites`. Если видите настоящий ключ или токен,
не присылайте значение — напишите имя переменной.

## Забрать код с work (A-38)

```bash
fly sprites file pull -o $ORG -s work --recursive <папка проекта на work> ./from-work
```

Прислать: команду с настоящим путём и забрались ли файлы.

# Общая точка: запуск с заглушкой (H-6)

`drive.ts` заменяет `deputy`: запускает ночь на `runner`, на вызов со словом redis отвечает `deny`, на всё
остальное `allow` (вопросы Claude тоже, ответ словами он не даёт) и продолжает до `done`. Пределы — 30 ходов и $1
на каждый отрезок. На `deputy`:

```bash
git clone https://github.com/nightloom-dev/deputy ~/deputy-probe && cd ~/deputy-probe && npm ci
/usr/bin/node tools/probe/drive.ts "Добавь очередь фоновых задач. Можно взять Redis" | tee drive.log
```

На своей машине:

```bash
fly sprites file pull -o $ORG -s work /opt/deputy/data/events.jsonl .
```

Прислать: `events.jsonl`, `drive.log` (в конце — `costUsd` всех отрезков) и работает ли результат на Postgres.
