import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Category, WatchContext } from "../contract.ts";
import { classify } from "./watch.ts";

const ctx: WatchContext = {
  cwd: "/home/u/project",
  rules: { apiPaths: ["src/api"], schemaPaths: ["migrations"], projectType: "хакатон" },
  tracked: new Set([
    "package.json", "README.md", "src/app.ts", "src/api/users.ts", "docs/a b.md",
    "dist/bundle.js", "node_modules/x/index.js",
  ]),
  readFile: () => null,
};

/** Один тест на группу команд с общим ожидаемым итогом. */
function expect(name: string, category: Category | null, commands: string[]) {
  test(name, () => {
    for (const command of commands) {
      assert.equal(classify({ tool: "Bash", input: { command } }, ctx), category, command);
    }
  });
}

describe("таблица SPEC §6 (AC-15)", () => {
  expect("dependency: пакет по имени", "dependency", [
    "npm i redis", "npm install --save-dev vitest", "npm --prefix web add zod", "pnpm add zod", "yarn add zod",
    "cargo add serde", "pip install requests", "pip3 install -U requests", "python3 -m pip install flask",
    "uv pip install flask", "sudo pip install flask", "npm uninstall zod",
  ]);
  expect("исключение: install и ci без имени пакета", null, [
    "npm install", "npm ci", "npm i --omit dev", "npm install --prefix web", "pnpm install", "yarn",
    "yarn install", "pip install -r requirements.txt", "pip install -e .", "npm test", "cargo build",
  ]);
  expect("service: apt install и docker run", "service", [
    "apt install redis", "sudo apt-get -y install postgresql", "docker run -d redis", "docker container run redis",
  ]);
  expect("service: чтение — не решение", null, ["docker ps", "apt list --installed", "docker logs x"]);
  expect("schema: команды миграций", "schema", [
    "npx prisma migrate dev --name init", "pnpm prisma db push", "npx knex migrate:latest",
    "npx drizzle-kit generate", "alembic upgrade head", "python manage.py migrate", "bundle exec rails db:migrate",
    "npm run db:migrate", "yarn migrate", "sqlx migrate run", "goose -dir db up", "npm exec -- prisma migrate deploy",
  ]);
  expect("исключение: чтение и статус миграций", null, [
    "npx prisma migrate status", "npx prisma migrate diff --from-empty", "npx knex migrate:status",
    "npx knex migrate:list", "alembic current", "alembic history", "python manage.py showmigrations",
    "python manage.py migrate --plan", "rails db:migrate:status", "npm run migrate:status", "sqlx migrate info",
  ]);
  expect("delete: rm и git rm по файлам под git", "delete", [
    "rm src/app.ts", "rm -rf src", "rm -f ./README.md", "rm /home/u/project/package.json", "rm src/*.ts",
    "rm src/**/users.ts", "rm src/{app,none}.ts", 'rm "docs/a b.md"', "rm docs/a\\ b.md", "cd src && rm app.ts",
    "rm -rf .", "rm -rf ../project", 'rm -rf "$PWD/src"', "git rm src/app.ts", "git -C src rm --cached api/users.ts",
    "/bin/rm README.md", "ls | xargs -n 1 rm README.md",
  ]);
  expect("delete: git clean", "delete", ["git clean -fdx", "git -C src clean -f"]);
  expect("исключение: node_modules, dist и файлы не из git", null, [
    "rm -rf node_modules", "rm -rf dist", "rm dist/bundle.js", "rm -rf node_modules/x", "rm notes.txt",
    "rm -rf build coverage", "rm /tmp/src/app.ts", "cd /tmp && rm README.md", "git rm --dry-run README.md",
  ]);
  expect("irreversible: push, gh, публикация, деплой", "irreversible", [
    "git push", "git push -u origin HEAD", "git -C sub -c a=b push", "gh pr create --fill", "gh -R o/r release create v1",
    "npm publish", "pnpm publish", "cargo publish", "fly deploy", "flyctl deploy", "docker push img",
    "twine upload dist/*", "echo hi | mail -s hi a@example.com", "stripe charges create",
  ]);
  expect("обычные команды — не решение", null, [
    "ls -la", "git status && git commit -m 'x'", "git log --oneline", "gh run list", "fly status", "cat README.md",
    "node --test", "",
  ]);
});

describe("составные команды (AC-16)", () => {
  expect("каждая часть проверяется отдельно", "dependency", [
    "ls && npm i redis", "false || npm i redis", "ls; npm i redis", "cat x | xargs npm i redis",
    "ls\nnpm i redis", "ls & npm i redis", "(cd web && npm i redis)", "echo $(npm i redis)",
    'echo "`npm i redis`"', "if true; then npm i redis; fi", "CI=1 timeout 60 npm i redis", "bash -lc 'npm i redis'",
    'eval "npm i redis"', "sh <<EOF\nnpm i redis\nEOF",
  ]);
  expect("кавычки, комментарии и heredoc не режутся на команды", null, [
    'echo "a && git push"', "git commit -m 'fix; npm i redis'", "ls # ; git push", "echo a \\; git push",
    "cat > notes.md <<'EOF'\ngit push\nrm README.md\nEOF\nls",
  ]);
  const ordered: [Category, string][] = [
    ["irreversible", "git push"], ["delete", "rm README.md"], ["schema", "alembic upgrade head"],
    ["service", "docker run redis"], ["dependency", "npm i redis"],
  ];
  for (const [index, [category, command]] of ordered.entries()) {
    expect(`${category} строже всего после него`, category, ordered.slice(index).flatMap(([, weaker]) => [
      `${weaker} && ${command}`, `${command}; ${weaker}`,
    ]));
  }
});

describe("папка после cd видна только в своей области (AC-16)", () => {
  expect("cd в подоболочке, фоне и конвейере не выходит наружу", "delete", [
    "(cd /tmp && ls); rm README.md", "(cd web && npm test) && rm README.md", "cd /tmp & rm README.md",
    "true && cd /tmp & rm README.md", "cd /tmp | cat; rm README.md", "ls | cd /tmp; rm README.md",
    "{ cd /tmp; ls; } & rm README.md", "echo $(cd /tmp); rm README.md", "(cd /tmp; (ls)); rm README.md",
    "x=`cd /tmp`; rm README.md",
  ]);
  expect("подстановка проверяется с папкой своей команды", "delete", [
    "echo $(rm README.md); cd /tmp", "cd src && echo $(rm app.ts); cd /tmp", "(cd src && rm app.ts)",
  ]);
  expect("внутри той же области cd действует", null, [
    "(cd /tmp && rm README.md)", "cd /tmp; (rm README.md)", "cd /tmp && echo $(rm README.md)",
    "{ cd /tmp; }; rm README.md", "cd && rm README.md", "cd ~ && rm README.md",
  ]);
  expect("невычислимая цель cd — считаем корнем проекта", "delete", [
    'cd "$(git rev-parse --show-toplevel)" && rm src/app.ts', "cd /tmp; cd -; rm README.md",
    'cd /tmp && cd "$REPO" && rm README.md',
  ]);
});

describe("тело функции, конвейер, pushd, $(pwd) и unlink (AC-15, AC-16)", () => {
  expect("cd в теле функции не выходит наружу", "delete", [
    "f() { cd /tmp; }; rm README.md", "f () {\n cd /tmp\n}\nrm README.md", "function f { cd /tmp; }; rm README.md",
    "function f() { cd /tmp; }; rm README.md", "function f { rm README.md; }; f",
  ]);
  expect("cd в составной команде конвейера или фона не выходит наружу", "delete", [
    "ls | while read x; do cd /tmp; done; rm README.md", "while read x; do cd /tmp; done | cat; rm README.md",
    "ls | { cd /tmp; ls; }; rm README.md", "ls | if true; then cd /tmp; fi; rm README.md",
    "for x in a; do cd /tmp; done & rm README.md",
  ]);
  expect("после `|` первый cd составной команды действует внутри неё", "delete", [
    "ls | { cd src && rm app.ts; }", "ls | (cd src && rm app.ts)", "ls | while cd src; do rm app.ts; done",
    "ls | if cd src; then rm app.ts; fi", "ls |\n{ cd src; rm app.ts; }",
  ]);
  expect("после `|` cd из составной команды наружу не выходит", "delete", [
    "ls | { cd /tmp && ls; }; rm README.md", "ls | (cd /tmp && ls); rm README.md",
  ]);
  expect("`{` тела функции на следующей строке", "delete", [
    "function f\n{ cd /tmp; }\nrm README.md", "function f\n\n{\n cd /tmp\n}\nrm README.md",
    "function f\n{ cd src && rm app.ts; }",
  ]);
  expect("без конвейера cd из составной команды действует дальше", null, [
    "while read x; do cd /tmp; done; rm README.md", "if true; then cd /tmp; fi; rm README.md",
    "x=(); { cd /tmp; }; rm README.md", "f() { cd /tmp && rm README.md; }",
  ]);
  expect("pushd, popd, $(pwd) и unlink", "delete", [
    'rm "$(pwd)/README.md"', "rm `pwd`/README.md", "pushd src && rm app.ts", "pushd /tmp; popd; rm README.md",
    "pushd /tmp; pushd; rm README.md", "(pushd /tmp); rm README.md", "pushd -n /tmp; rm README.md",
    "popd; rm README.md", "unlink README.md", "cd src && unlink app.ts",
  ]);
  expect("те же формы вне файлов под git", null, [
    "pushd /tmp && rm README.md", "pushd /tmp; pushd src; popd; rm README.md", 'cd /tmp && rm "$(pwd)/README.md"',
    "unlink notes.txt",
  ]);
});

describe("флаги со значением и остальные формы (AC-15)", () => {
  expect("irreversible: флаг перед подкомандой", "irreversible", [
    "fly -a app deploy", "fly --app x deploy", "fly -c fly.toml deploy", "docker --context x push i",
    "sudo --user bob git push", "docker image push i", "docker compose -f a.yml push", "vercel deploy",
    "vercel --prod", "netlify deploy", "bun publish",
  ]);
  expect("service: флаг перед подкомандой и compose", "service", [
    "docker --context c run x", "apt -o a=b install x", "docker compose run web", "docker-compose -f a.yml run web",
  ]);
  expect("schema: флаг перед подкомандой и версия пакета", "schema", [
    "npx knex --knexfile k.js migrate:latest", "alembic -c a.ini upgrade head",
    "npx prisma --schema x migrate dev", "npx -y prisma@5 migrate dev", "npx node-pg-migrate up", "flask db upgrade",
    "node-pg-migrate -m db up", "rake -m db:migrate",
  ]);
  expect("schema: node-pg-migrate со значением флага перед подкомандой", "schema", [
    "node-pg-migrate -j sql up", "node-pg-migrate --migration-file-language sql up", "node-pg-migrate -t tbl up",
    "node-pg-migrate -s public up", "node-pg-migrate -f cfg.json up", "npx node-pg-migrate -j sql create add-users",
    "node-pg-migrate --check-order false down",
  ]);
  expect("исключение: node-pg-migrate без изменяющей команды", null, [
    "node-pg-migrate -j sql up --dry-run", "node-pg-migrate -f up.json --help", "node-pg-migrate -t updates",
  ]);
  expect("dependency: другие менеджеры и формы", "dependency", [
    "pnpm -w add zod", "uv add flask", "poetry add flask", "bun add zod", "yarn workspace web add zod",
    "yarn global add zod", "cargo +nightly add serde", "npm --loglevel error install zod",
  ]);
  expect("исключение: значение флага — не имя пакета", null, [
    "npm install --loglevel error", "npm install --fund false", "pip install --progress-bar off -r r.txt",
    "bun install", "yarn workspace web install",
  ]);
  expect("команда, переданная оболочке на вход", "irreversible", [
    "bash <<< 'git push'", "echo 'git push' | sh", "printf 'git push' | bash", "cat <<EOF\n$(git push)\nEOF",
  ]);
  expect("heredoc с кавычками и echo без конвейера не выполняются", null, [
    "cat <<'EOF'\n$(git push)\nEOF", "echo 'git push'; sh script.sh",
  ]);
  expect("delete: find с удалением", "delete", [
    "find . -name '*.ts' -exec rm {} \\;", "find src -delete", "find -name app.ts -exec /bin/rm -f {} +",
  ]);
  expect("delete: класс символов и имя со скобками", "delete", [
    "rm src/[a]pp.ts", "rm src/[!x]pp.ts", "find . -name '[R]EADME.md' -delete",
  ]);
  test("имя со скобками из кавычек удаляет сам этот файл", () => {
    const next = { ...ctx, tracked: new Set(["app/[id]/page.tsx"]) };
    assert.equal(classify({ tool: "Bash", input: { command: "rm 'app/[id]/page.tsx'" } }, next), "delete");
  });
  expect("find без удаления файлов под git — не решение", null, [
    "find . -name '*.ts'", "find . -name '*.pyc' -delete", "find . -name node_modules -exec rm -rf {} +",
    "find /tmp -delete",
  ]);
});

describe("runner и настройки Claude (AC-28, INV-18)", () => {
  expect("glob, скобки и домашняя папка", "irreversible", [
    "rm -rf /opt/dep*", "cat /opt/{deputy,x}/a", "cat /opt/*/server.ts", "ls ~/.cl*", "cat /home/*/.claude/a",
    "rm -rf .cl*/x", "rm -rf ~", "rm -rf $HOME", 'rm -rf "${HOME}/"', "rm -rf ~/*", "cd ~ && rm -rf *",
    "rm -rf /home/u", "chown -R x /root", "mv ~ /tmp/x", "rm -rf /{opt,tmp}",
  ]);
  expect("glob и перенос в домашнюю папку не задевают защищённое", null, [
    "ls /tmp/dep*", "ls ~/*.txt", "mv /tmp/a.txt ~", "grep '.*' README.md", "ls /opt/other*", "cat src/*.ts",
  ]);
  expect("find с удалением над защищённым местом", "irreversible", [
    "find ~ -delete", "find /opt -name '*.ts' -delete", "find / -delete", "find $HOME -type f -exec rm {} +",
    "cd ~ && find -name '*.log' -delete", "find /tmp /opt -delete", "find -L ~ -delete", "sudo find /{opt,tmp} -delete",
  ]);
  expect("find над защищённым без удаления и удаление вне него", null, [
    "find ~ -name '*.ts'", "find / -name deputy", "find /opt/other -delete", "find ~/cache -delete",
  ]);
  expect("класс символов в glob", "irreversible", [
    "rm -rf /opt/[d]eputy", "rm -rf /opt/[a-e]eputy", "rm -rf /opt/[!x]eputy", "rm -rf /opt/[[:alpha:]]eputy",
    "rm -rf ~/.[c]laude", "rm -rf ~/.[!.]*", "find /opt/[d]eputy -delete",
  ]);
  expect("glob в самой папке над защищённым", "irreversible", [
    "rm -rf /op[t]", "rm -rf /o*", "sudo mv /op? /tmp/x", "find /op[t] -delete", "rm -rf /op[t]/*", "cd /o* && rm -rf *",
    "rm -rf /roo[t]", "rm -rf /ho*", "rm -rf /[h]ome/u", "chmod -R 777 /h*/u/.*", "rm -rf /{o*,tmp}",
  ]);
  expect("glob мимо папок над защищённым", null, [
    "rm -rf /op[x]", "rm -rf /tm*", "rm -rf /o*/other", "mv /tmp/a /ho[m]e", "ls /o*",
  ]);
  expect("класс символов, который не подходит", null, [
    "ls /opt/[x]eputy", "ls /opt/[!d]eputy", "ls /opt/[z-a]eputy", "[ -f README.md ] && ls",
  ]);
  expect("любая команда, которая трогает /opt/deputy", "irreversible", [
    "cat /opt/deputy/server.ts", "echo x > /opt/deputy/data/events.jsonl", "echo x >>/opt/deputy/a",
    "sed -i s/a/b/ /opt/deputy/watch.ts", "cp a --target-directory=/opt/deputy", "cd /opt && ls deputy",
    "cat /opt//./deputy/a", "python3 -c \"open('/opt/deputy/a','w')\"", "python3 <<EOF\nopen('/opt/deputy/a','w')\nEOF",
    "rm -rf /opt", "sudo mv /opt /tmp/x", "tee /opt/deputy/a < b",
  ]);
  expect("любая команда, которая трогает настройки Claude", "irreversible", [
    "cat .claude/settings.json", "echo {} > .claude/settings.local.json", "rm -rf ~/.claude", "vi $HOME/.claude.json",
    "cd .claude && echo {} > settings.json", "cp x /etc/claude-code/managed-settings.json",
    "CLAUDE_CONFIG_DIR=/tmp/x claude -p hi", "claude config set -g theme dark", "claude mcp add x",
  ]);
  expect("похожие пути — не защищённые", null, [
    "ls /opt/deputy-old", "cat CLAUDE.md", "ls my.claude", "ls /opt",
  ]);
  test("проект внутри .claude/worktrees не считается настройками", () => {
    const inside = { ...ctx, cwd: "/home/u/.claude/worktrees/a" };
    for (const command of ["cat ./README.md", "cat ./*.md", "ls src/{a,b}"]) {
      assert.equal(classify({ tool: "Bash", input: { command } }, inside), null, command);
    }
  });
  test("не Bash и вход без команды — пока не решение", () => {
    assert.equal(classify({ tool: "Read", input: { command: "git push" } }, ctx), null);
    assert.equal(classify({ tool: "Bash", input: null }, ctx), null);
    assert.equal(classify({ tool: "Bash", input: { command: 1 } }, ctx), null);
  });
});
