#!/usr/bin/env bash
# Стенд одной командой (SPEC §14 A1, AC-39). Повторный запуск ничего не создаёт заново.
#
#   FLY_ORG=<организация> CLAUDE_CONNECTION_ID=<id коннектора> tools/provision.sh
#
# Необязательные: SPEND_LIMIT_USD (на каждый Sprite в месяц, по умолчанию 5), CLAUDE_PROVIDER (anthropic).
# DEPUTY_VIDEO_URL — адрес https:// видео для публичной главной, уходит сервису http на deputy. Задавайте при каждом
# запуске: запуск без неё регистрирует сервис заново, и ссылка со страницы пропадает.
# Нужны на машине: flyctl от 0.5.34 (после `fly auth login`, админ организации), node, tar.
# Ключей скрипт не читает и не печатает: на Sprites уходит только адрес шлюза и заглушка (ADR-0011).
# Команды fly — из docs.fly.io/flyctl/cmd, поля ответов — из Sprites API 2026-12-01.
set -euo pipefail

: "${FLY_ORG:?set FLY_ORG to your Fly.io organization name}"
: "${CLAUDE_CONNECTION_ID:?set CLAUDE_CONNECTION_ID to your Claude connector id (step H-1)}"
SPEND_LIMIT_USD=${SPEND_LIMIT_USD:-5}
CLAUDE_PROVIDER=${CLAUDE_PROVIDER:-anthropic}
[[ $CLAUDE_CONNECTION_ID =~ ^[A-Za-z0-9_-]+$ && $CLAUDE_CONNECTION_ID != sk-* ]] ||
  { echo "CLAUDE_CONNECTION_ID must be the connector id, not a key or a URL" >&2; exit 1; }
[[ $SPEND_LIMIT_USD =~ ^[1-9][0-9]*$ ]] || { echo "SPEND_LIMIT_USD must be a whole number of dollars" >&2; exit 1; }
DEPUTY_VIDEO_URL=${DEPUTY_VIDEO_URL:-}
[[ -z $DEPUTY_VIDEO_URL || $DEPUTY_VIDEO_URL =~ ^https://[^[:space:]]+$ ]] ||
  { echo "DEPUTY_VIDEO_URL must be an https:// URL without spaces" >&2; exit 1; }

ROOT=$(cd "$(dirname "$0")/.." && pwd)
BASE_URL="http://sprite.internal/v1/gateway/$CLAUDE_PROVIDER/$CLAUDE_CONNECTION_ID"
APP=/opt/deputy
RUN_AS=deputyd # не root: иначе Claude Code может отказать в bypassPermissions (A-9)
# Данные публичной страницы из корня репо: едут с кодом, если есть (ADR-0018, ADR-0021).
PAGE_DATA=(results.json translations.json)
APP_TEMPLATE= # адрес приложения с {sprite} вместо имени (A-63)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

say() { echo "== $*"; }

# field k1 k2 ... — значение из JSON на stdin; массив — по элементу в строке, нет значения — пусто.
field() {
  node -e 'let v = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    for (const k of process.argv.slice(1)) v = v?.[k];
    console.log(Array.isArray(v) ? v.join("\n") : v ?? "");' "$@"
}

api() { fly sprites api -o "$FLY_ORG" "$1" -H 'Sprites-Api-Version: 2026-12-01'; }
sprite() { api "/v1/sprites/$1"; }
# remote <sprite> <bash-скрипт> [аргументы скрипта...]
remote() {
  local name=$1 script=$2
  shift 2
  fly sprites exec -o "$FLY_ORG" -s "$name" --no-stdin --timeout 10m -- bash -lc "set -euo pipefail; $script" provision "$@"
}

check_fly() {
  local version
  version=$(fly version)
  node -e 'const m = process.argv[1].match(/(\d+)\.(\d+)\.(\d+)/);
    const [a, b, c] = m ? m.slice(1).map(Number) : [0, 0, 0];
    process.exit(a > 0 || b > 5 || (b === 5 && c >= 34) ? 0 : 1);' "$version" ||
    { echo "flyctl 0.5.34 or newer is required, found: $version" >&2; return 1; }
  say "flyctl: $version"
}

# ensure_sprite <имя> — имя и метка совпадают (SPEC §3).
ensure_sprite() {
  local name=$1 names labels
  names=$(fly sprites list -o "$FLY_ORG" -q)
  if grep -Fxq "$name" <<<"$names"; then
    say "Sprite $name: exists"
  else
    say "Sprite $name: creating"
    fly sprites create -o "$FLY_ORG" "$name" --label "$name" --skip-console
  fi
  labels=$(sprite "$name" | field labels)
  grep -Fxq "$name" <<<"$labels" || {
    say "Sprite $name: adding label $name"
    fly sprites labels add -o "$FLY_ORG" "$name" "$name"
  }
}

ensure_spend_limit() {
  local name=$1 cents
  cents=$(sprite "$name" | field spend_limit amount_cents)
  if [[ $cents == $((SPEND_LIMIT_USD * 100)) ]]; then
    say "spend limit on $name: \$$SPEND_LIMIT_USD"
  else
    say "spend limit on $name: setting \$$SPEND_LIMIT_USD"
    fly sprites spend-limit set -o "$FLY_ORG" "$name" "$SPEND_LIMIT_USD"
  fi
}

# Гранты только от метки deputy к метке work (ADR-0005). ensure_grant <id> <сервис>
ensure_grant() {
  local id=$1 service=$2
  if api "/v1/service-grants/$service/$id" >/dev/null 2>&1; then
    say "grant $id: exists"
  else
    say "grant $id: creating"
    fly sprites grants create -o "$FLY_ORG" "$id" --service "$service" --source-label deputy --target-label work
  fi
}

# Node 24, Claude Code не ниже 2.1.349, пользователь сервиса. Печатает, что нашёл (A-7, A-9, A-10).
# На work (там же, где sudo) — ещё репо проекта: без git runner держит каждый вызов. Повторный git init файлы не трогает.
# Там же Postgres и база demo: demo-app без DATABASE_URL ходит в неё через сокет под именем процесса. Есть — не трогаем.
# shellcheck disable=SC2016 # переменные раскрываются внутри Sprite
ensure_runtime() {
  local name=$1 sudoer=$2
  say "runtime on $name"
  remote "$name" '
    if ! /usr/bin/node -v 2>/dev/null | grep -q "^v24\."; then
      curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
      sudo apt-get install -y nodejs
    fi
    /usr/bin/node -v | grep "^v24\."
    claude_version() { claude --version | grep -oE "[0-9]+\.[0-9]+\.[0-9]+" | head -n1; }
    old_claude() { [ "$(printf "%s\n" 2.1.349 "$(claude_version)" | sort -V | head -n1)" != 2.1.349 ]; }
    if old_claude; then
      claude update
      # Новая версия ложится в ~/.local/bin, а при входе этого каталога в PATH могло не быть.
      export PATH="$HOME/.local/bin:$PATH"; hash -r
    fi
    if old_claude; then echo "Claude Code is older than 2.1.349" >&2; exit 1; fi
    echo "Claude Code $(claude_version)"
    id "$1" >/dev/null 2>&1 || sudo useradd --system --create-home --shell /bin/bash "$1"
    if [ "$2" = sudo ] && ! sudo test -f "/etc/sudoers.d/$1"; then
      echo "$1 ALL=(ALL) NOPASSWD:ALL" | sudo tee "/etc/sudoers.d/$1" >/dev/null
      sudo chmod 440 "/etc/sudoers.d/$1"
    fi
    if [ "$2" = sudo ]; then sudo -H -u "$1" git init -q "/home/$1/project"; fi
    if [ "$2" = sudo ]; then
      cd / # из домашней папки чужого пользователя psql ругается
      if ! command -v pg_ctlcluster >/dev/null; then
        sudo apt-get update
        sudo apt-get install -y postgresql
      fi
      for _ in $(seq 30); do pg_isready -q && break; sleep 1; done
      pg_isready -q || { echo "Postgres did not respond in 30 s: check pg_lsclusters" >&2; exit 1; }
      roles=$(sudo -u postgres psql -Atc "select rolname from pg_roles")
      grep -Fxq "$1" <<<"$roles" || sudo -u postgres createuser --createdb "$1"
      bases=$(sudo -u postgres psql -Atc "select datname from pg_database")
      grep -Fxq demo <<<"$bases" || sudo -u postgres createdb --owner "$1" demo
      sudo -u "$1" psql -d demo -c "select 1" >/dev/null
      version=$(sudo -u postgres psql -Atc "show server_version")
      echo "Postgres $version"
    fi
    id "$1"
  ' "$RUN_AS" "$sudoer"
}

pack_code() {
  local -a files=(package.json package-lock.json src)
  local data
  for data in "${PAGE_DATA[@]}"; do
    if [[ -f $ROOT/$data ]]; then files+=("$data"); fi
  done
  CODE_SUM=$(cd "$ROOT" && find "${files[@]}" -type f | LC_ALL=C sort |
    while IFS= read -r file; do echo "$file $(cksum <"$file")"; done | cksum | tr ' ' '-')
  COPYFILE_DISABLE=1 tar -C "$ROOT" -czf "$TMP/code.tgz" "${files[@]}"
}

# Метка версии пишется после перезапуска сервисов: сбой на полпути повторится целиком.
# shellcheck disable=SC2016
read_code_sum() {
  FOUND_SUM=$(remote "$1" 'cat "$1/.provision-sum" 2>/dev/null || true' "$APP")
}

# shellcheck disable=SC2016
push_code() {
  local name=$1 stale
  stale=$(printf ' "$1/%s"' "${PAGE_DATA[@]}")
  say "code to $name:$APP: copying"
  fly sprites file push -o "$FLY_ORG" -s "$name" "$TMP/code.tgz" /tmp/deputy-code.tgz
  remote "$name" '
    sudo mkdir -p "$1/data"
    sudo rm -rf "$1/src" "$1/node_modules"'"$stale"'
    sudo tar --no-same-owner -xzf /tmp/deputy-code.tgz -C "$1"
    cd "$1"
    sudo /usr/bin/npm ci --omit=dev --no-audit --no-fund
    sudo chown -R "$2" "$1/data"
  ' "$APP" "$RUN_AS"
}

# ensure_service <sprite> <сервис> <порт> [файл сервера]
# Без файла — только адрес: admin и http обслуживает один процесс (A-17).
# Описание несёт контрольную сумму определения: изменилось — регистрируем заново.
ensure_service() {
  local name=$1 service=$2 port=$3 server=${4:-} description found
  local -a command=()
  if [[ -n $server ]]; then
    command=(-- sudo -u "$RUN_AS" env "HOME=/home/$RUN_AS" "ANTHROPIC_BASE_URL=$BASE_URL"
      ANTHROPIC_API_KEY=sprites)
    if [[ $service == runner ]]; then command+=("DEPUTY_PROJECT_DIR=/home/$RUN_AS/project"); fi
    # Время на страницах идёт в поясе процесса, а на Sprite это UTC: владельцу нужно киевское.
    if [[ $service == http ]]; then command+=("TZ=Europe/Kyiv"); fi
    if [[ $service == http && -n $APP_TEMPLATE ]]; then command+=("DEPUTY_APP_URL=$APP_TEMPLATE"); fi
    if [[ $service == http && -n $DEPUTY_VIDEO_URL ]]; then command+=("DEPUTY_VIDEO_URL=$DEPUTY_VIDEO_URL"); fi
    command+=(/usr/bin/node "$APP/$server")
    [[ -f $ROOT/$server ]] || echo "!! $server does not exist yet: service $service will not start until it does"
  fi
  description="deputy $service $(echo "$port ${command[*]-}" | cksum | tr ' ' '-')"
  found=$(sprite "$name" | field services "$service" description)
  if [[ $found == "$description" ]]; then
    say "service $service on $name: already registered"
  else
    say "service $service on $name: registering"
    fly sprites services register -o "$FLY_ORG" "$name" "$service" --port "$port" \
      --description "$description" ${command[@]+"${command[@]}"}
  fi
}

restart_service() {
  say "service $2 on $1: restarting with the new code"
  fly sprites services restart -o "$FLY_ORG" "$1" "$2"
}

# Закрывает адрес сервиса, если он открыт без входа.
ensure_private() {
  local name=$1 service=$2 exposure
  exposure=$(sprite "$name" | field services "$service" exposure)
  if [[ $exposure == public ]]; then
    say "service $service on $name: closing the public URL"
    fly sprites config update -o "$FLY_ORG" "$name" --private-service "$service"
  fi
}

ensure_public_http() {
  local name=$1 exposure
  exposure=$(sprite "$name" | field services http exposure)
  if [[ $exposure == public ]]; then
    say "service http on $name: public"
  else
    say "service http on $name: making it public"
    fly sprites config update -o "$FLY_ORG" "$name" --url-auth public
  fi
}

# setup_code <sprite> <сервис> <порт> <файл сервера>
setup_code() {
  local name=$1 service=$2 port=$3 server=$4 current=no
  read_code_sum "$name"
  if [[ $FOUND_SUM == "$CODE_SUM" ]]; then current=yes; else push_code "$name"; fi
  ensure_service "$name" "$service" "$port" "$server"
  if [[ $current == no ]]; then
    restart_service "$name" "$service"
    # shellcheck disable=SC2016
    remote "$name" 'echo "$2" | sudo tee "$1/.provision-sum" >/dev/null' "$APP" "$CODE_SUM"
  fi
}

check_fly
pack_code

# Лимит — сразу после создания, до того как на Sprite что-то запустится.
for name in work deputy; do
  ensure_sprite "$name"
  ensure_spend_limit "$name"
done

ensure_grant deputy-work-runner runner
for capability in checkpoint fork start destroy; do
  ensure_grant "deputy-work-$capability" "sprite.$capability"
done

ensure_runtime work sudo # SPEC §12: у пользователя на work есть sudo
ensure_runtime deputy no

setup_code work runner 8090 src/runner/server.ts
ensure_private work runner

# Короткий адрес Sprite — https://<имя>-<код организации>: из адреса work получается шаблон для любого имени.
work_url=$(sprite work | field url)
if [[ $work_url == https://work-* ]]; then
  APP_TEMPLATE="https://{sprite}${work_url#https://work}"
else
  echo "!! work has no URL like https://work-…: not setting DEPUTY_APP_URL, the report will have no links to the app" >&2
fi

setup_code deputy http 8080 src/deputy/server.ts
ensure_service deputy admin 8081
ensure_private deputy admin
ensure_public_http deputy

say "done. Gateway URL used by the services: $BASE_URL"
