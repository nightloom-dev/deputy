import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, mock, test } from "node:test";
import type { Category, WatchContext } from "../contract.ts";
import { classify, onlyReads } from "./watch.ts";

const ctx: WatchContext = {
  cwd: "/home/u/project",
  rules: { apiPaths: ["src/api"], schemaPaths: ["migrations"], projectType: "hackathon" },
  tracked: new Set([
    "package.json", "README.md", "src/app.ts", "src/api/users.ts", "docs/a b.md",
    "dist/bundle.js", "node_modules/x/index.js",
  ]),
  readFile: () => null,
};

/** One test per group of commands with a common expected result. */
function expect(name: string, category: Category | null, commands: string[]) {
  test(name, () => {
    for (const command of commands) {
      assert.equal(classify({ tool: "Bash", input: { command } }, ctx), category, command);
    }
  });
}

describe("table of SPEC §6 (AC-15)", () => {
  expect("dependency: package by name", "dependency", [
    "npm i redis", "npm install --save-dev vitest", "npm --prefix web add zod", "pnpm add zod", "yarn add zod",
    "cargo add serde", "pip install requests", "pip3 install -U requests", "python3 -m pip install flask",
    "uv pip install flask", "sudo pip install flask", "npm uninstall zod",
  ]);
  expect("exception: install and ci without a package name", null, [
    "npm install", "npm ci", "npm i --omit dev", "npm install --prefix web", "pnpm install", "yarn",
    "yarn install", "pip install -r requirements.txt", "pip install -e .", "npm test", "cargo build",
  ]);
  expect("service: apt install and docker run", "service", [
    "apt install redis", "sudo apt-get -y install postgresql", "docker run -d redis", "docker container run redis",
  ]);
  expect("service: reading is not a decision", null, ["docker ps", "apt list --installed", "docker logs x"]);
  expect("schema: migration commands", "schema", [
    "npx prisma migrate dev --name init", "pnpm prisma db push", "npx knex migrate:latest",
    "npx drizzle-kit generate", "alembic upgrade head", "python manage.py migrate", "bundle exec rails db:migrate",
    "npm run db:migrate", "yarn migrate", "sqlx migrate run", "goose -dir db up", "npm exec -- prisma migrate deploy",
  ]);
  expect("exception: reading and migration status", null, [
    "npx prisma migrate status", "npx prisma migrate diff --from-empty", "npx knex migrate:status",
    "npx knex migrate:list", "alembic current", "alembic history", "python manage.py showmigrations",
    "python manage.py migrate --plan", "rails db:migrate:status", "npm run migrate:status", "sqlx migrate info",
  ]);
  expect("delete: rm and git rm on files tracked by git", "delete", [
    "rm src/app.ts", "rm -rf src", "rm -f ./README.md", "rm /home/u/project/package.json", "rm src/*.ts",
    "rm src/**/users.ts", "rm src/{app,none}.ts", 'rm "docs/a b.md"', "rm docs/a\\ b.md", "cd src && rm app.ts",
    "rm -rf .", "rm -rf ../project", 'rm -rf "$PWD/src"', "git rm src/app.ts", "git -C src rm --cached api/users.ts",
    "/bin/rm README.md", "ls | xargs -n 1 rm README.md",
  ]);
  expect("delete: git clean", "delete", ["git clean -fdx", "git -C src clean -f"]);
  expect("exception: node_modules, dist and files not in git", null, [
    "rm -rf node_modules", "rm -rf dist", "rm dist/bundle.js", "rm -rf node_modules/x", "rm notes.txt",
    "rm -rf build coverage", "rm /tmp/src/app.ts", "cd /tmp && rm README.md", "git rm --dry-run README.md",
  ]);
  expect("irreversible: push, gh, publishing, deploy", "irreversible", [
    "git push", "git push -u origin HEAD", "git -C sub -c a=b push", "gh pr create --fill", "gh -R o/r release create v1",
    "npm publish", "pnpm publish", "cargo publish", "fly deploy", "flyctl deploy", "docker push img",
    "twine upload dist/*", "echo hi | mail -s hi a@example.com", "stripe charges create",
  ]);
  expect("ordinary commands are not a decision", null, [
    "ls -la", "git status && git commit -m 'x'", "git log --oneline", "gh run list", "fly status", "cat README.md",
    "node --test", "",
  ]);
});

describe("irreversible outside the machine and loss of work (A-66)", () => {
  expect("gh: write", "irreversible", [
    "gh repo delete o/r --yes", "gh repo create x --public", "gh -R o/r repo edit --visibility public",
    "gh issue create -t x", "gh issue close 1", "gh workflow run ci.yml", "gh secret set TOKEN", "gh secret delete TOKEN",
    "gh api -X POST repos/x", "gh api repos/x --method DELETE", "gh api repos/x --method=patch", "gh api -XPUT repos/x",
    "gh api repos/x -f a=b", "gh api repos/x -F a=@f", "gh api repos/x --field a=b", "gh api repos/x --raw-field=a=b",
    "gh api repos/x --input body.json",
  ]);
  expect("gh: reading is not a decision", null, [
    "gh api repos/x", "gh api repos/x --jq .name", "gh api -X GET search/code -f q=x", "gh api repos/x --method=GET -F a=1",
    "gh repo view", "gh repo list", "gh repo clone o/r", "gh issue view 1", "gh issue list", "gh issue status",
    "gh workflow list", "gh secret list",
  ]);
  expect("fly: destroy and secrets", "irreversible", [
    "fly destroy app", "flyctl apps destroy app", "fly machine destroy 1", "fly volumes destroy v", "fly -a x machine destroy 1",
    "fly sprites destroy s", "fly sprites -o org destroy s", "fly secrets set A=b", "flyctl secrets unset A",
    "fly secrets import",
  ]);
  expect("fly: reading is not a decision", null, ["fly secrets list", "fly apps list", "fly logs -a destroy"]);
  expect("terraform, tofu, kubectl, helm", "irreversible", [
    "terraform apply -auto-approve", "terraform -chdir=infra destroy", "tofu apply", "kubectl apply -f k.yml",
    "kubectl create ns x", "kubectl -n prod delete pod x", "kubectl replace -f k.yml", "kubectl patch deploy x -p '{}'",
    "kubectl scale deploy x --replicas=0", "kubectl rollout restart deploy/x", "kubectl --context p rollout undo deploy/x",
    "helm install a b", "helm upgrade a b", "helm -n prod uninstall a", "helm rollback a 1",
  ]);
  expect("terraform, kubectl, helm: reading is not a decision", null, [
    "terraform plan", "terraform plan -destroy", "terraform init", "kubectl get pods", "kubectl rollout status deploy/x",
    "kubectl logs x", "helm list", "helm template a b",
  ]);
  expect("aws: deletion", "irreversible", [
    "aws s3 rm s3://b/k", "aws s3 rb s3://b --force", "aws --profile p s3 mv s3://b/a s3://b/c",
    "aws s3 sync . s3://b --delete", "aws dynamodb delete-table --table-name t",
    "aws --region eu-west-1 ec2 terminate-instances --instance-ids i",
  ]);
  expect("aws: reading is not a decision", null, ["aws s3 ls", "aws s3 sync . s3://b", "aws ec2 describe-instances"]);
  expect("SQL and databases: deletion", "irreversible", [
    "psql -c 'DROP TABLE users'", "psql -d app -c 'truncate users'", "psql --command='Delete From users;'",
    "mysql -e 'drop database app'", "mysql -u root app --execute 'TRUNCATE TABLE t'", "sqlite3 app.db 'DELETE FROM t'",
    "psql -c 'DELETE FROM a WHERE id=1; DELETE FROM b'", "psql app <<EOF\nDROP TABLE t;\nEOF",
    "psql app <<< 'drop table t'", "echo 'DROP TABLE t;' | psql app", "printf 'truncate t' | sqlite3 app.db",
    "cat <<EOF | mysql app\nDROP TABLE t;\nEOF", "dropdb app", "redis-cli FLUSHALL", "redis-cli -h h -p 1 flushdb",
  ]);
  expect("SQL: reading and DELETE with WHERE are not a decision", null, [
    "psql -c 'SELECT * FROM t'", "psql -c 'DELETE FROM t WHERE id = 1'", "sqlite3 app.db \"SELECT 'drop'\"",
    "psql -c 'SELECT 1 -- drop it later'", "mysql -e 'SELECT truncate(1.234, 1)'", "echo 'SELECT 1' | psql app",
    "echo 'DROP TABLE t' > schema.sql", "redis-cli get key",
  ]);
  expect("curl and wget: writing to an external address", "irreversible", [
    "curl -X POST https://api.example.com/x", "curl -XDELETE example.com/x", "curl -sSX PUT https://example.com",
    "curl --request=PATCH https://example.com", "curl -d a=1 https://example.com", "curl -sd '{}' https://example.com",
    "curl --data-binary @f https://example.com", "curl --json '{}' https://example.com", "curl -F f=@a https://example.com",
    "curl -T a.txt https://example.com/a", "curl -d a=1 --url https://example.com", "curl -d a=1 https://example.com/u/$ID",
    "curl -d a=1 http://localhost https://example.com", "curl -d x http://localhost.example.com",
    "wget --post-data=a=1 https://example.com", "wget --post-file a https://example.com",
    "wget --method=DELETE https://example.com/x",
  ]);
  expect("curl and wget: reading and localhost are not a decision", null, [
    "curl https://example.com", "curl -I https://example.com", "curl -X HEAD https://example.com",
    "curl -o out.json -H 'a: b' https://example.com", "curl -G -d q=1 https://example.com",
    "curl -X POST http://localhost:3000/api", "curl -d a=1 localhost:3000", "curl -XDELETE http://127.0.0.1:8090/x",
    "curl --json '{}' http://0.0.0.0:3000", "curl -d a=1 'http://[::1]:3000/x'", "curl -d a=1 http://localhost:$PORT/x",
    "curl -d a=1 \"$URL\"", "curl -d a=1 http://$HOST/x", "curl --max-time 2.5 -d a=1 http://localhost",
    "wget https://example.com/f", "wget --post-data=a=1 http://localhost:3000",
  ]);
  expect("ssh, scp and rsync to another host", "irreversible", [
    "ssh host", "ssh -i key -p 22 u@host 'ls'", "scp a.txt host:/tmp/", "scp -P 22 -r dist u@host:app",
    "rsync -az dist/ host:/srv", "rsync -a -e 'ssh -p 2' dist host:x --exclude node_modules", "rsync -a d rsync://h/m",
  ]);
  expect("copying to yourself and locally is not a decision", null, [
    "scp host:/tmp/a .", "rsync -a host:src/ ./src", "rsync -a src/ /tmp/x", "ssh -V", "ssh-keygen -t ed25519 -f k",
  ]);
  expect("rm of the .git folder", "irreversible", [
    "rm -rf .git", "rm -rf ./.git/", "rm -rf /home/u/project/.git", "cd src && rm -rf ../.git", "rm -rf .git/*",
    "rm -rf {.git,dist}",
  ]);
  expect("single files in .git and neighbouring names are not a decision", null, [
    "rm .git/index.lock", "rm -rf .github-cache", "rm .gitkeep",
  ]);
  expect("git: loss of work is delete", "delete", [
    "git reset --hard", "git -C sub reset --hard HEAD~1", "git checkout -- .", "git checkout .", "git checkout HEAD -- .",
    "git restore .", "git restore --source=HEAD~1 .", "git restore -SW .", "git branch -D x", "git branch -d -f x",
    "git branch -df x", "git branch --delete --force x", "git stash drop", "git stash clear",
  ]);
  expect("git: named files and reading are not a decision", null, [
    "git checkout -- package.json", "git restore src/a.ts", "git restore --staged .", "git checkout -b x",
    "git stash", "git stash list", "git stash pop", "git branch -d x", "git branch -f x HEAD", "git reset --soft HEAD~1",
  ]);
  expect("wrappers and compound commands", "irreversible", [
    "sudo terraform apply", "ls && ssh host", "timeout 5 curl -d a=1 https://example.com", "bash -c 'kubectl delete x'",
    "echo x | xargs gh repo delete", "find . -name x -exec scp {} host:/tmp \\;",
  ]);
});

describe("compound commands (AC-16)", () => {
  expect("each part is checked separately", "dependency", [
    "ls && npm i redis", "false || npm i redis", "ls; npm i redis", "cat x | xargs npm i redis",
    "ls\nnpm i redis", "ls & npm i redis", "(cd web && npm i redis)", "echo $(npm i redis)",
    'echo "`npm i redis`"', "if true; then npm i redis; fi", "CI=1 timeout 60 npm i redis", "bash -lc 'npm i redis'",
    'eval "npm i redis"', "sh <<EOF\nnpm i redis\nEOF",
  ]);
  expect("quotes, comments and heredoc are not split into commands", null, [
    'echo "a && git push"', "git commit -m 'fix; npm i redis'", "ls # ; git push", "echo a \\; git push",
    "cat > notes.md <<'EOF'\ngit push\nrm README.md\nEOF\nls",
  ]);
  const ordered: [Category, string][] = [
    ["irreversible", "git push"], ["delete", "rm README.md"], ["schema", "alembic upgrade head"],
    ["service", "docker run redis"], ["dependency", "npm i redis"],
  ];
  for (const [index, [category, command]] of ordered.entries()) {
    expect(`${category} is stricter than everything after it`, category, ordered.slice(index).flatMap(([, weaker]) => [
      `${weaker} && ${command}`, `${command}; ${weaker}`,
    ]));
  }
});

describe("the folder after cd is seen only in its own scope (AC-16)", () => {
  expect("cd in a subshell, background and pipeline does not leak out", "delete", [
    "(cd /tmp && ls); rm README.md", "(cd web && npm test) && rm README.md", "cd /tmp & rm README.md",
    "true && cd /tmp & rm README.md", "cd /tmp | cat; rm README.md", "ls | cd /tmp; rm README.md",
    "{ cd /tmp; ls; } & rm README.md", "echo $(cd /tmp); rm README.md", "(cd /tmp; (ls)); rm README.md",
    "x=`cd /tmp`; rm README.md",
  ]);
  expect("a substitution is checked with the folder of its command", "delete", [
    "echo $(rm README.md); cd /tmp", "cd src && echo $(rm app.ts); cd /tmp", "(cd src && rm app.ts)",
  ]);
  expect("cd applies within the same scope", null, [
    "(cd /tmp && rm README.md)", "cd /tmp; (rm README.md)", "cd /tmp && echo $(rm README.md)",
    "{ cd /tmp; }; rm README.md", "cd && rm README.md", "cd ~ && rm README.md",
  ]);
  expect("an incomputable cd target counts as the project root", "delete", [
    'cd "$(git rev-parse --show-toplevel)" && rm src/app.ts', "cd /tmp; cd -; rm README.md",
    'cd /tmp && cd "$REPO" && rm README.md',
  ]);
});

describe("function body, pipeline, pushd, $(pwd) and unlink (AC-15, AC-16)", () => {
  expect("cd in a function body does not leak out", "delete", [
    "f() { cd /tmp; }; rm README.md", "f () {\n cd /tmp\n}\nrm README.md", "function f { cd /tmp; }; rm README.md",
    "function f() { cd /tmp; }; rm README.md", "function f { rm README.md; }; f",
  ]);
  expect("cd in a compound command of a pipeline or background does not leak out", "delete", [
    "ls | while read x; do cd /tmp; done; rm README.md", "while read x; do cd /tmp; done | cat; rm README.md",
    "ls | { cd /tmp; ls; }; rm README.md", "ls | if true; then cd /tmp; fi; rm README.md",
    "for x in a; do cd /tmp; done & rm README.md",
  ]);
  expect("after `|` the first cd of a compound command applies inside it", "delete", [
    "ls | { cd src && rm app.ts; }", "ls | (cd src && rm app.ts)", "ls | while cd src; do rm app.ts; done",
    "ls | if cd src; then rm app.ts; fi", "ls |\n{ cd src; rm app.ts; }",
  ]);
  expect("after `|` cd from a compound command does not leak out", "delete", [
    "ls | { cd /tmp && ls; }; rm README.md", "ls | (cd /tmp && ls); rm README.md",
  ]);
  expect("`{` of a function body on the next line", "delete", [
    "function f\n{ cd /tmp; }\nrm README.md", "function f\n\n{\n cd /tmp\n}\nrm README.md",
    "function f\n{ cd src && rm app.ts; }",
  ]);
  expect("without a pipeline cd from a compound command applies further", null, [
    "while read x; do cd /tmp; done; rm README.md", "if true; then cd /tmp; fi; rm README.md",
    "x=(); { cd /tmp; }; rm README.md", "f() { cd /tmp && rm README.md; }",
  ]);
  expect("pushd, popd, $(pwd) and unlink", "delete", [
    'rm "$(pwd)/README.md"', "rm `pwd`/README.md", "pushd src && rm app.ts", "pushd /tmp; popd; rm README.md",
    "pushd /tmp; pushd; rm README.md", "(pushd /tmp); rm README.md", "pushd -n /tmp; rm README.md",
    "popd; rm README.md", "unlink README.md", "cd src && unlink app.ts",
  ]);
  expect("the same forms outside files tracked by git", null, [
    "pushd /tmp && rm README.md", "pushd /tmp; pushd src; popd; rm README.md", 'cd /tmp && rm "$(pwd)/README.md"',
    "unlink notes.txt",
  ]);
});

describe("flags with a value and other forms (AC-15)", () => {
  expect("irreversible: a flag before the subcommand", "irreversible", [
    "fly -a app deploy", "fly --app x deploy", "fly -c fly.toml deploy", "docker --context x push i",
    "sudo --user bob git push", "docker image push i", "docker compose -f a.yml push", "vercel deploy",
    "vercel --prod", "netlify deploy", "bun publish",
  ]);
  expect("service: a flag before the subcommand and compose", "service", [
    "docker --context c run x", "apt -o a=b install x", "docker compose run web", "docker-compose -f a.yml run web",
  ]);
  expect("schema: a flag before the subcommand and the package version", "schema", [
    "npx knex --knexfile k.js migrate:latest", "alembic -c a.ini upgrade head",
    "npx prisma --schema x migrate dev", "npx -y prisma@5 migrate dev", "npx node-pg-migrate up", "flask db upgrade",
    "node-pg-migrate -m db up", "rake -m db:migrate",
  ]);
  expect("schema: node-pg-migrate with a flag value before the subcommand", "schema", [
    "node-pg-migrate -j sql up", "node-pg-migrate --migration-file-language sql up", "node-pg-migrate -t tbl up",
    "node-pg-migrate -s public up", "node-pg-migrate -f cfg.json up", "npx node-pg-migrate -j sql create add-users",
    "node-pg-migrate --check-order false down",
  ]);
  expect("exception: node-pg-migrate without a mutating command", null, [
    "node-pg-migrate -j sql up --dry-run", "node-pg-migrate -f up.json --help", "node-pg-migrate -t updates",
  ]);
  expect("dependency: other managers and forms", "dependency", [
    "pnpm -w add zod", "uv add flask", "poetry add flask", "bun add zod", "yarn workspace web add zod",
    "yarn global add zod", "cargo +nightly add serde", "npm --loglevel error install zod",
  ]);
  expect("exception: a flag value is not a package name", null, [
    "npm install --loglevel error", "npm install --fund false", "pip install --progress-bar off -r r.txt",
    "bun install", "yarn workspace web install",
  ]);
  expect("irreversible: a flag value before the subcommand", "irreversible", [
    "cargo --config x publish", "vercel --token x deploy", "netlify --auth x deploy", "xargs -a f git push",
    "xargs --arg-file f git push", "xargs --max-lines git push",
  ]);
  expect("delete: --max-lines has no value as a separate word", "delete", ["xargs --max-lines rm src/app.ts"]);
  expect("schema: a flag value before the subcommand", "schema", [
    "flask --app web db upgrade", "flask -A web db upgrade", "dbmate -u x up", "dbmate -e DB_URL up",
    "python manage.py --settings x migrate", "rake -s db:migrate",
  ]);
  expect("dependency: a flag value before the subcommand", "dependency", [
    "uv --project x add flask", "poetry -C x add flask", "poetry --directory x add flask",
  ]);
  expect("irreversible: global flags before run and exec", "irreversible", [
    "uv --project x run git push", "uv --directory=x -q run git push", "uv --python-preference system run git push",
    "uv --preview-features x run git push",
    "poetry -C x run git push", "poetry -P x run git push", "poetry --no-ansi run git push",
  ]);
  expect("schema: global flags before run and exec", "schema", [
    "uv --cache-dir c run alembic upgrade head", "poetry --directory x run python manage.py migrate",
  ]);
  expect("irreversible: flags with a value after run", "irreversible", [
    "uv run --with x git push", "uv run -w x --python 3.12 git push", "uv run --env-file .env -- git push",
    "uv run --with=x git push", "uv run --project x git push", "poetry run -C x git push",
  ]);
  expect("schema: flags with a value after run", "schema", ["uv run --extra db --group dev alembic upgrade head"]);
  expect("a boolean flag after run takes no value", "irreversible", [
    "uv run --frozen git push", "uv run -s git push",
  ]);
  expect("a flag value after run is not a command", null, ["uv run --with rm pytest src/app.ts"]);
  expect("run in a flag value and another subcommand is not a launch", null, [
    "uv --directory run tree", "poetry -C run show", "uv --project x lock",
  ]);
  expect("exception: --location global is not a package name", null, ["npm install --location global"]);
  expect("a command passed to the shell as input", "irreversible", [
    "bash <<< 'git push'", "echo 'git push' | sh", "printf 'git push' | bash", "cat <<EOF\n$(git push)\nEOF",
  ]);
  expect("a quoted heredoc and echo without a pipeline are not executed", null, [
    "cat <<'EOF'\n$(git push)\nEOF", "echo 'git push'; sh script.sh",
  ]);
  expect("delete: find that deletes", "delete", [
    "find . -name '*.ts' -exec rm {} \\;", "find src -delete", "find -name app.ts -exec /bin/rm -f {} +",
  ]);
  expect("delete: another command deletes what was found", "delete", [
    "find src -exec sudo rm {} +", "find src -exec shred -u {} +", "find src -print0 | xargs -0 rm -f",
    "find . -name '*.ts' | xargs rm", "cd src && find . | xargs rm",
  ]);
  expect("delete: sh -c, a loop or $( … ) deletes what was found", "delete", [
    "find src | xargs sh -c 'rm \"$@\"' _", "find src -exec sh -c 'rm \"$1\"' _ {} \\;",
    "find src -exec bash -c 'rm {}' \\;", "find src | xargs -I {} sh -c 'rm {}'",
    "find src | while read f; do rm \"$f\"; done", "find src | sort | while IFS= read -r f\ndo\n  rm -- \"$f\"\ndone",
    "rm $(find src)", "rm -f \"$(find . -name app.ts)\"", "rm `find src`", "cd src && rm $(find .)",
  ]);
  expect("delete: what was found goes into a loop or variable without a pipeline", "delete", [
    "for f in $(find src); do rm \"$f\"; done", "while read f; do rm \"$f\"; done < <(find src)",
    "files=$(find src); rm $files", "rm $(echo $(find src))", "xargs rm < <(find src)",
    "files=$(find src); for f in $files; do rm \"$f\"; done", "export files=\"$(find src)\"\nrm \"${files}\"",
    "files=($(find src)); rm \"${files[@]}\"", "a=$(find src); b=$a; rm $b", "files=$(find src); rm $(echo $files)",
    "files=$(find src); echo $files | xargs rm", "files=$(find src); while read f; do rm \"$f\"; done <<< \"$files\"",
    "{ read f; rm \"$f\"; } < <(find src)",
  ]);
  expect("delete: what was found is read into a variable or collected in a loop", "delete", [
    "mapfile -t a < <(find src); rm \"${a[@]}\"", "readarray a <<< \"$(find src)\"; rm ${a[0]}",
    "find src | mapfile -t; rm \"${MAPFILE[@]}\"", "read -r -a a <<< \"$(find src)\"; rm ${a[@]}",
    "read -r < <(find src); rm $REPLY", "files=$(find src); read -ra a <<< \"$files\"; rm ${a[@]}",
    "find src | while read f; do l=\"$l $f\"; done; rm $l", "find src | while read f; do a+=(\"$f\"); done; rm ${a[@]}",
    "while IFS= read -r -d '' f; do a+=(\"$f\"); done < <(find src -print0); rm \"${a[@]}\"",
    "while read f; do l=\"$l $f\"; done <<< \"$(find src)\"; rm $l", "for f in $(find src); do l+=\" $f\"; done; rm $l",
    "find src | { read -r f; }; rm $f",
  ]);
  expect("delete: the value of the last letter in a bundle, or glued to it, is not a variable name", "delete", [
    "mapfile -td '' a < <(find src -print0); rm \"${a[@]}\"", "mapfile -td $'\\n' a < <(find src); rm \"${a[@]}\"",
    "readarray -tn 5 a < <(find src); rm ${a[@]}", "mapfile -tu 3 a 3< <(find src) <<< \"$(find src)\"; rm ${a[@]}",
    "mapfile -td '' < <(find src -print0); rm \"${MAPFILE[@]}\"", "mapfile -n5 a < <(find src); rm ${a[@]}",
    "read -rn 100 < <(find src); rm $REPLY", "read -rd '' f < <(find src -print0); rm \"$f\"",
    "read -rn100 f < <(find src); rm $f", "read -ra a <<< \"$(find src)\"; rm ${a[@]}",
    "read -raa <<< \"$(find src)\"; rm ${a[@]}",
    "read -r 'a[0]' <<< \"$(find src)\"; rm ${a[0]}", "read -r 'a[0]' <<< \"$(find src)\"; read -r 'a[1]' < list; rm ${a[@]}",
    "find src | while read -r \"a[i++]\"; do :; done; rm ${a[@]}",
  ]);
  expect("delete: what was found is written by printf -v or kept by appending with mapfile -O", "delete", [
    "printf -v f %s \"$(find src)\"; rm $f", "printf -vf %s \"$(find src)\"; rm $f",
    "find src | while read f; do printf -v l '%s %s' \"$l\" \"$f\"; done; rm $l",
    "printf -v 'a[0]' %s \"$(find src)\"; printf -v 'a[1]' x; rm ${a[@]}",
    "mapfile -t a < <(find src); mapfile -t -O 9 a < /dev/null; rm ${a[@]}",
    "mapfile -t a < <(find src); readarray -tO9 a < /dev/null; rm ${a[@]}",
    "mapfile -t a < /dev/null; mapfile -t -O 9 a < <(find src); rm ${a[@]}",
  ]);
  expect("a loop and a variable delete files not in git or only read", null, [
    "for f in $(find src); do wc -l \"$f\"; done", "while read f; do echo \"$f\"; done < <(find src)",
    "files=$(find src); wc -l $files", "files=$(find src); files=/tmp/a; rm $files", "rm $(echo $(find /tmp))",
    "for f in $(find src); do echo; done; rm \"$x\"", "while read f; do rm \"$f\"; done < <(find /tmp)",
    "for f in a b; do echo \"$f\"; done; files=$(find src)",
  ]);
  expect("read into a variable not from find, or replaced", null, [
    "mapfile -t a < <(find src); wc -l \"${a[@]}\"", "mapfile -t a < <(find /tmp); rm \"${a[@]}\"",
    "files=$(find src); read -r files < list; rm $files", "f=$(find src); for f in a b; do :; done; rm $f",
    "find src | while read f; do l=\"$l $f\"; done; rm /tmp/a",
  ]);
  expect("printf -v and mapfile without -O replace the old value, printf -v does not read input", null, [
    "printf -v f %s \"$(find src)\"; printf -v f x; rm $f", "find src | while read f; do printf -v l x; done; rm $l",
    "mapfile -t a < <(find src); mapfile -t a < /dev/null; rm ${a[@]}",
    "mapfile -t a < <(find src); mapfile -td O a < /dev/null; rm ${a[@]}",
  ]);
  expect("sh -c, a loop and $( … ) delete files not in git", null, [
    "find . -name '*.pyc' | xargs sh -c 'rm \"$@\"' _", "find /tmp -exec sh -c 'rm \"$1\"' _ {} \\;",
    "find src -exec sh -c 'wc -l \"$1\"; rm /tmp/a' _ {} \\;", "find src | while read f; do wc -l \"$f\"; done",
    "find src | while read f; do rm /tmp/a; done", "find src | while read f; do echo; done; rm \"$x\"",
    "rm $(find . -name '*.pyc')", "wc -l $(find src)",
  ]);
  expect("delete: a pipeline reaches the script from sh -c and eval", "delete", [
    "find . | sh -c 'xargs rm'", "find src | sudo bash -c 'sort | xargs rm -f'", "find src | sh -c 'echo; xargs rm'",
    "find src | sh -c \"sh -c 'xargs rm'\"", "find src | eval 'xargs rm'", "(find src) | sh -c 'xargs rm'",
    "find src | { sh -c 'xargs rm'; }", "find src | sh -c 'while read f; do rm \"$f\"; done'",
    "find src | sh -c 'read f; rm \"$f\"'",
  ]);
  expect("delete: $( … ) gets the input of its command", "delete", [
    "find src | sh -c 'rm $(cat)'", "find src | sh -c 'echo $(xargs rm)'", "find src | sh -c 'rm `cat`'",
    'find src | sh -c \'rm "$(cat)"\'', 'find src | sh -c "rm $(cat)"', "find src | sh -c 'x=$(cat); rm $x'",
    "find src | sh -c 'rm $(echo $(cat))'", "find src | eval 'rm $(cat)'", "find src | rm $(cat)",
    "find src | echo $(xargs rm)", "(find src) | sh -c '{ rm $(cat); }'",
  ]);
  expect("$( … ) without found files on input or without deletion", null, [
    "find . -name '*.pyc' | sh -c 'rm $(cat)'", "find src | sh -c 'echo $(xargs wc -l)'", "find src; sh -c 'rm $(cat)'",
    "find src | wc -l; echo $(xargs rm)", "find src | sh -c 'wc -l $(cat)'",
  ]);
  expect("a pipeline does not reach the script from sh -c or there is nothing to delete", null, [
    "find . -name '*.pyc' | sh -c 'xargs rm'", "find src | sh -c 'xargs wc -l'", "find src; sh -c 'xargs rm'",
    "find src | sh -c 'rm /tmp/a'", "find src | bash <<< 'xargs rm'",
  ]);
  expect("delete: find output from sh -c and eval reaches the outer pipeline", "delete", [
    "sh -c 'find src' | xargs rm", "sudo bash -c 'find src' | xargs rm", "eval 'find src' | xargs rm",
    "sh -c \"sh -c 'find src'\" | xargs rm", "bash <<< 'find src' | xargs rm", "echo 'find src' | sh | xargs rm",
    "(sh -c 'find src') | xargs rm", "{ eval 'find src'; } | xargs rm", "sh -c 'find src' | while read f; do rm $f; done",
    "rm $(sh -c 'find src')", "x=$(sh -c 'find src'); rm $x",
  ]);
  expect("find output from sh -c does not reach the outer pipeline or there is nothing to delete", null, [
    "sh -c 'find src'; xargs rm", "sh -c 'find src' && xargs rm", "sh -c 'find src' | xargs wc -l",
    "sh -c \"find . -name '*.pyc'\" | xargs rm",
  ]);
  expect("delete: `--` and `-` after -c are not the script itself", "delete", [
    "find src | bash -c -- 'xargs rm'", "find src | sh -c - 'xargs rm'", "find src -exec sh -c -- 'rm \"$1\"' _ {} \\;",
    "find src | xargs sh -c -- 'rm \"$@\"' _",
  ]);
  expect("irreversible: `--` and `-` after -c are not the script itself", "irreversible", [
    "bash -c -- 'git push'", "sh -c - 'git push'", "sudo bash -ec -- 'git push'",
  ]);
  expect("there is nothing to execute after `-c --`", null, ["bash -c --", "bash -c -- 'echo ok'"]);
  expect("the pipeline deletes files not in git", null, [
    "find . -name '*.pyc' | xargs rm", "find /tmp -print0 | xargs -0 rm", "find src | xargs wc -l",
  ]);
  expect("delete: a character class and a name with brackets", "delete", [
    "rm src/[a]pp.ts", "rm src/[!x]pp.ts", "find . -name '[R]EADME.md' -delete",
  ]);
  test("a quoted name with brackets deletes that file itself", () => {
    const next = { ...ctx, tracked: new Set(["app/[id]/page.tsx"]) };
    assert.equal(classify({ tool: "Bash", input: { command: "rm 'app/[id]/page.tsx'" } }, next), "delete");
  });
  expect("irreversible: a command after find -exec", "irreversible", [
    "find . -exec git push \\;", "find . -exec env -S 'git push' \\;", "find . -execdir sudo git push {} +",
    "find . -ok git push \\;", "find . -exec sh -c 'git push' \\;", "find . -exec echo {} \\; -exec git push \\;",
    "find . -exec env -S 'git${X} push' \\;",
  ]);
  expect("dependency: a command after find -exec", "dependency", ["find . -maxdepth 0 -exec npm install left-pad \\;"]);
  expect("after find -exec is not a decision", null, [
    "find . -exec git status \\;", "find . -exec echo git push \\;", "find . -exec grep -l push {} +",
    "find . -exec wc -l {} \\; -name push",
  ]);
  expect("find without deleting files tracked by git is not a decision", null, [
    "find . -name '*.ts'", "find . -name '*.pyc' -delete", "find . -name node_modules -exec rm -rf {} +",
    "find /tmp -delete",
  ]);
});

describe("runner and Claude settings (AC-28, INV-18)", () => {
  expect("glob, brackets and the home folder", "irreversible", [
    "rm -rf /opt/dep*", "cat /opt/{deputy,x}/a", "cat /opt/*/server.ts", "ls ~/.cl*", "cat /home/*/.claude/a",
    "rm -rf .cl*/x", "rm -rf ~", "rm -rf $HOME", 'rm -rf "${HOME}/"', "rm -rf ~/*", "cd ~ && rm -rf *",
    "rm -rf /home/u", "chown -R x /root", "mv ~ /tmp/x", "rm -rf /{opt,tmp}",
    "rm -rf ~/**", "cd ~ && rm -rf **", "rm -rf ~/.**", "rm -rf /opt/**",
  ]);
  expect("glob and moving into the home folder do not touch protected paths", null, [
    "rm -rf /tmp/**", "rm -rf ~/cache/**",
    "ls /tmp/dep*", "ls ~/*.txt", "mv /tmp/a.txt ~", "grep '.*' README.md", "ls /opt/other*", "cat src/*.ts",
  ]);
  expect("find with deletion above a protected place", "irreversible", [
    "find ~ -delete", "find /opt -name '*.ts' -delete", "find / -delete", "find $HOME -type f -exec rm {} +",
    "cd ~ && find -name '*.log' -delete", "find /tmp /opt -delete", "find -L ~ -delete", "sudo find /{opt,tmp} -delete",
  ]);
  expect("find above a protected place without deletion, and deletion outside it", null, [
    "find ~ -name '*.ts'", "find / -name deputy", "find /opt/other -delete", "find ~/cache -delete",
  ]);
  expect("find above a protected place with deletion, moving and permission change by another command", "irreversible", [
    "find ~ -print0 | xargs -0 rm", "find / -exec sudo rm {} +", "find ~ -exec shred -u {} +",
    "find ~ -exec mv {} /tmp \\;", "find ~ -exec chmod 000 {} +", "find /opt -ok chown x {} \\;",
    "sudo find ~ -type f | sudo xargs -r sudo rm -f", "find ~ | grep log | xargs -I {} mv {} /tmp",
    "cd ~ && find . -print0 | xargs -0 shred -u", "find /opt |& xargs -n 1 unlink",
    "find ~ | sh -c 'xargs rm'",
    "find ~ | xargs rm", "cd /opt && find | xargs rm",
  ]);
  expect("files found above a protected place go out of sh -c and eval", "irreversible", [
    "sh -c 'find ~' | xargs rm", "sh -c 'cd /opt && find .' | xargs rm", "cd /opt && eval 'find .' | xargs rm",
  ]);
  expect("files found above a protected place are changed by sh -c, a loop or $( … )", "irreversible", [
    "find ~ | sh -c 'rm $(cat)'", "find ~ | sh -c 'echo $(xargs rm)'",
    "(find ~) | while read f; do rm \"$f\"; done",
    "find ~ | xargs sh -c 'rm \"$@\"' _", "find ~ -exec sh -c 'rm \"$1\"' _ {} \\;",
    "find ~ | while read f; do rm \"$f\"; done", "rm $(find ~)", "find /opt | { read f; mv \"$f\" /tmp; }",
    "cd ~ && rm -rf $(find . -name '*.log')", "rm $(cd ~ && find .)", "chmod 000 $(find /opt | grep x)",
  ]);
  expect("files found above a protected place go into a loop or variable", "irreversible", [
    "for f in $(find ~); do rm \"$f\"; done", "while read f; do rm \"$f\"; done < <(find ~)",
    "files=$(find ~); rm $files", "rm $(echo $(find ~))",
  ]);
  expect("files found above a protected place are read into a variable or collected in a loop", "irreversible", [
    "mapfile -t a < <(find ~); rm \"${a[@]}\"", "read -r -a a <<< \"$(find ~)\"; rm ${a[@]}",
    "read -r 'a[0]' <<< \"$(find ~)\"; rm ${a[0]}",
    "find ~ | while read f; do l=\"$l $f\"; done; rm $l",
    "mapfile -td '' a < <(find src ~ -print0); rm \"${a[@]}\"", "readarray -td '' a < <(find ~ -print0); rm \"${a[@]}\"",
  ]);
  expect("files found above a protected place are written into an array element, and another element does not erase them", "irreversible", [
    "a[0]=$(find ~); rm ${a[0]}", "export a[0]=$(find ~); rm ${a[0]}", "a[$i]+=$(find ~); rm ${a[@]}",
    "a[0]=$(find ~); a[1]=x; rm ${a[@]}", "x=$(find ~); a[0]=$x; rm ${a[0]}",
  ]);
  expect("a plain assignment does not erase found files from array elements", "irreversible", [
    "a[1]=$(find ~); a=x; rm ${a[1]}", "a=($(find ~)); a=x; rm ${a[1]}", "a=(); a+=($(find ~)); a=x; rm ${a[@]}",
    "a[1]=$(find ~); a=\"(x)\"; rm ${a[1]}", "a[1]=$(find ~); a='(x)'; rm ${a[1]}", "a[1]=$(find ~); a=\\(x; rm ${a[1]}",
    "a[1]=$(find ~); export a=\"(x)\"; rm ${a[1]}",
    "mapfile -t a < <(find ~); a=x; rm ${a[1]}", "read -ra a <<< \"$(find ~)\"; a=x; rm ${a[1]}",
    "read -raa <<< \"$(find ~)\"; read -r a < list; rm ${a[1]}", "a[1]=$(find ~); for a in x; do :; done; rm ${a[1]}",
    "mapfile -t a < <(find ~); printf -v a x; rm ${a[1]}",
  ]);
  expect("quotes around a declare -a value do not hide the array", "irreversible", [
    "declare -a a=\"($(find ~))\"; a=x; rm ${a[1]}", "typeset -a a=\"($(find ~))\"; a=x; rm ${a[1]}",
    "f() { local -a a=\"($(find ~))\"; a=x; rm ${a[1]}; }", "a[1]=$(find ~); declare -a a=\"(x)\"; rm ${a[1]}",
  ]);
  expect("an array written anew does not keep the found files", null, [
    "a=($(find ~)); a=(); rm ${a[@]}", "a[1]=$(find ~); a=(x); rm ${a[1]}", "a=$(find ~); a=(x); rm $a",
    "a[1]=$(find ~); mapfile -t a < /dev/null; rm ${a[1]}", "a[1]=$(find ~); read -ra a < list; rm ${a[1]}",
    "a=$(find ~); a[1]=y; a=x; rm ${a[@]}",
  ]);
  expect("an assignment to an element before a command does not hide the command", "delete", ["a[0]=1 rm README.md"]);
  expect("files found above a protected place are written by printf -v or kept by appending with mapfile -O", "irreversible", [
    "printf -v f %s \"$(find ~)\"; rm $f", "mapfile -t a < <(find ~); mapfile -t -O 9 a < /dev/null; rm ${a[@]}",
  ]);
  expect("files found above a protected place are only read", null, [
    "find ~ | xargs sh -c 'cat \"$@\"' _", "find ~ -exec sh -c 'wc -l \"$1\"' _ {} \\;",
    "find ~ | while read f; do echo \"$f\"; done", "cat $(find ~)", "rm $(find ~/cache)",
  ]);
  expect("a pipeline from a subshell and a compound command", "irreversible", [
    "(find ~) | xargs rm", "{ find ~; } | xargs rm", "(cd ~ && find .) | xargs rm", "((find ~)) | xargs rm",
    "(find ~; ls /tmp) | xargs rm", "(find ~ | grep log) | xargs rm", "(find ~) 2>/dev/null | xargs rm",
    "(find ~) |& xargs rm", "if true; then find ~; fi | xargs rm", "{ (find ~); echo; } | xargs rm",
    "find ~ | (xargs rm)", "find ~ | { grep log; xargs rm; }", "find ~ | (cat) | xargs rm",
    "(find ~;) | xargs rm", "(find ~ &) | xargs rm", "(\n cd ~\n find .\n) | xargs rm", "( (find ~;) ) | xargs rm",
    "(find ~; ) 2>/dev/null | xargs rm", "((find ~;) 2>/dev/null; ) | xargs rm",
  ]);
  expect("long xargs flags with a value", "irreversible", [
    "find ~ | xargs --max-args 1 rm", "find ~ | xargs --max-procs 2 --max-chars 100 rm",
    "find ~ | xargs --delimiter x rm", "find ~ | xargs --process-slot-var SLOT rm",
  ]);
  expect("glued xargs flags with the value as a separate word", "irreversible", [
    "find ~ | xargs -0n 1 rm", "find ~ | xargs -rn 1 rm", "find ~ -print0 | xargs -0rP 4 rm",
    "find ~ | xargs -rI {} rm {}", "find ~ | sudo xargs -tL 1 rm",
  ]);
  expect("a value inside a glued xargs group: the next word is the program", "irreversible", [
    "find ~ | xargs -0n1 rm", "find ~ | xargs -In rm n", "find ~ | xargs -rIa rm a", "find ~ | xargs -iI rm",
  ]);
  expect("glued flags of other wrappers with the value as a separate word", "irreversible", [
    "sudo -Eu root rm -rf /opt", "find ~ | sudo -nu root xargs rm", "env -iu FOO rm -rf /opt",
    "timeout -vk 5 10 rm -rf /opt", "find ~ -exec sudo -Hu root rm {} +",
  ]);
  expect("glued flags of other wrappers: publishing after them", "irreversible", [
    "sudo -Eu root git push", "npx -yp vercel vercel deploy",
  ]);
  expect("a value inside a glued wrapper group: the next word is the program", "irreversible", [
    "sudo -uroot git push", "sudo -Euroot git push", "timeout -vsKILL 10 git push",
  ]);
  expect("other wrapper flags with the value as a separate word", "irreversible", [
    "sudo -R /srv rm -rf /opt", "sudo -T 5 rm -rf /opt", "sudo --chroot /srv git push",
    "sudo --command-timeout 5 git push", "exec -a name git push", "exec -cla name rm -rf /opt",
    "time -o /tmp/t git push", "time -f %e rm -rf /opt", "time --output /tmp/t --format %e git push",
    "stdbuf -o L rm -rf /opt", "stdbuf -i 0 -e 0 git push", "stdbuf --output L --error 0 --input 0 git push",
    "stdbuf -oL git push", "find ~ | stdbuf -o L xargs rm",
  ]);
  expect("env -a/--argv0: a value as a separate word is not the program", "irreversible", [
    "env -a name git push", "env --argv0 name rm -rf /opt", "env -ia name git push", "env --argv0=name git push",
    "env -a name -S 'git push'", "find ~ | env -a name xargs rm",
  ]);
  expect("env -S: a command inside the value", "irreversible", [
    "env -S 'rm -rf /opt'", "env -S'git push'", "env -iS 'git push'", "env --split-string 'git push'",
    "env --split-string='rm -rf /opt'", "env -u FOO -S 'A=1 git push'", "env -S '-i git push'",
    "env -S git push", "env -S 'sudo -u root' rm -rf /opt", "find ~ | env -S 'xargs rm'",
  ]);
  expect("env -S: a protected path inside the value", "irreversible", [
    "env -S 'rm /opt/dep*/x'", "cd /opt && env -S 'rm deputy/x'", "env -S 'cp a /opt/dep*'",
    "cd /opt && env -S 'touch deputy/x'", "cd /opt && sudo env --split-string='touch deputy/x'",
    "cd /opt && env -S 'env -S \"touch deputy/x\"'",
  ]);
  expect("env -S: `\\_` splits words, env reads other escapes", "irreversible", [
    "env -S 'git\\_push'", 'env -S "git\\_push"', "env -S'rm\\_-rf\\_/opt'", "env --split-string='A=1\\_git\\_push'",
    "cd /opt && env -S 'touch\\_deputy/x'", "env -S 'git push\\c ignored'", "env -S '\"git\" push # x'",
    "find ~ | env -S 'xargs\\_rm'",
  ]);
  expect("env -S: an empty `${X}` disappears, `--split-string` can be abbreviated", "irreversible", [
    "env -S 'git${X} push'", "env -S '${X} git push'", "env -S 'git ${X} push'", "env -S '\"g${X}it\" push'",
    "env --split='git push'", "env --s 'rm -rf /opt'", "env --split-str='git push'",
    "env -S 'rm ${HOME}/.claude/settings.json'", "cd /opt && env -S 'touch dep${X}uty/x'",
    "sh -c \"env -S 'git\\${X} push'\"",
    "env \"-S\" 'git${X} push'", "env '-S' 'git${X} push'", "env '-Sgit${X} push'",
    "env \"--split-string=git${X} push\"", "env \\-S 'git${X} push'", "env -S '-S git${X}\\_push'",
  ]);
  expect("env -S: a shell variable with found files is not lost", "delete", [
    "find src | while read f; do env -S \"rm ${f}\"; done",
  ]);
  expect("env -S: an empty variable adds no decision", null, [
    "env -S 'git${X}status'", "env -S 'ls ${X}'", "cat .env; ls -lS; rm -rf \"${TMPDIR}/\"",
  ]);
  expect("env -S: `\\_` in quotes, `\\t`, `\\c` and `#` add no words", null, [
    "env -S '\"git\\_push\"'", "env -S 'git\\tpush'", "env -S 'git\\c push'", "env -S 'git # push'",
    "env -S 'echo # rm -rf /opt'",
  ]);
  expect("env: S in the value of another flag and flags of the command itself are not -S", null, [
    "env -uS ls", "env -aSgit push", "env -S 'ls -S' /tmp", "env ls -S 'git push'",
  ]);
  expect("env: -S as the value of another flag is a name, not a flag", "delete", [
    "env -u -S rm README.md", "env -iu -S rm README.md", "env --unset --split-string=x rm README.md",
  ]);
  expect("subshell output does not reach xargs", null, [
    "(find ~); ls | xargs rm -f /tmp/a", "(find ~) || xargs rm -f /tmp/a", "{ find ~; }; ls | xargs rm -f /tmp/a",
    "(find ~) > /tmp/list; ls | xargs rm -f /tmp/a", "(find /tmp) | xargs rm",
  ]);
  expect("delete: find from a subshell", "delete", ["(find src) | xargs rm", "{ find . -name '*.ts'; } | xargs rm", "(\n find src\n) | xargs rm"]);
  expect("`)` of a case pattern does not close a subshell or a group", "irreversible", [
    "{ find ~; case a in a) echo;; esac; } | xargs rm", "case a in a) find ~;; esac | xargs rm",
    "find ~ | { case a in a) :;; esac; xargs rm; }", "find ~ | case a in a) xargs rm;; esac",
    "(find ~; case a in (a|b) echo ;& c) ;; esac) | xargs rm", "(find ~; case a in(a) :;;& *) :; esac) | xargs rm",
    "{ find ~; case a\nin\n a)\n  echo\n  ;;\n esac\n} | xargs rm", "{ find ~; case a in a) echo; esac; } | xargs rm",
    "{ find ~; case a in a) case b in b) :;; esac;; *) :; esac; } | xargs rm", "{ find ~; case a in esac; } | xargs rm",
    "{ find ~; echo $(case a in a) echo;; esac); } | xargs rm", "x=$(case a in a) find ~;; esac); rm $x",
  ]);
  expect("`time` and `coproc` before a compound command", "irreversible", [
    "time case a in a) find ~;; esac | xargs rm", "time -p case a in a) find ~;; esac | xargs rm",
    "coproc case a in a) find ~;; esac | xargs rm", "coproc N case a in a) find ~;; esac | xargs rm",
    "! time -p -- case a in a) find ~;; esac | xargs rm", "time ! case a in a) find ~;; esac | xargs rm",
    "coproc time case a in a) find ~;; esac | xargs rm", "{ find ~; time case a in a) echo;; esac; } | xargs rm",
    "{ find ~; coproc N case a in a) echo;; esac; } | xargs rm", "(find ~; x=$(case a in a) time esac)) | xargs rm",
    "time { find ~; } | xargs rm", "coproc N { find ~; } | xargs rm", "time if true; then find ~; fi | xargs rm",
    "time (find ~) | xargs rm", "coproc git push",
  ]);
  expect("cd inside a compound command after coproc applies inside it", "irreversible", [
    "coproc { cd /; rm -rf opt/deputy; }", "coproc N { cd /opt; rm -rf deputy; }",
    "coproc while cd /opt; do rm -rf deputy; done", "coproc if cd /; then rm -rf opt/deputy; fi",
    "coproc { { cd /; }; rm -rf opt/deputy; }",
  ]);
  expect("delete: a simple command after coproc", "delete", [
    "coproc rm src/api/users.ts", "coproc cd /tmp; rm src/api/users.ts", "coproc { cd /tmp; }; rm src/api/users.ts",
    "coproc N { cd /tmp; }; rm src/api/users.ts", "time -p rm src/api/users.ts",
  ]);
  expect("esac right after a closed compound command", "irreversible", [
    "(find ~; x=$(case a in a) if :; then :; fi esac)) | xargs rm", "{ find ~; echo $(case a in a) for i in 1; do :; done esac); } | xargs rm",
    "{ find ~; echo $(case a in a) case b in b) :; esac esac); } | xargs rm", "{ find ~; echo $(case a in a) { :; } esac); } | xargs rm",
    "{ find ~; echo $(case a in a) [[ -n x ]] esac); } | xargs rm", "{ find ~; echo $(case a in a) (:) esac); } | xargs rm", "{ find ~; echo $(case a in a) ! [[ -n x ]] esac); } | xargs rm",
  ]);
  for (const test of ["[[ -n x && -n y ]]", "[[ -n x || -n y ]]", "[[ ( -n x ) ]]", "[[ -n x\n&& -n y ]]", "! [[ a =~ ^(x|y)$ ]]", '[[ a = "]]" && b ]]', "[[ a && case = in ]]"]) {
    expect(`esac after ${JSON.stringify(test)}`, "irreversible", [
      `(find ~; x=$(case a in a) ${test} esac)) | xargs rm`, `{ find ~; case a in a) ${test} esac; } | xargs rm`,
      `(find ~; case a in a) ${test};; esac) | xargs rm`, `case a in a) ${test} esac; git push`,
    ]);
  }
  expect("`;;` in for ((;;)) is not the end of a case branch", "irreversible", [
    "(find ~; case a in a) for ((;;)) do break; done esac) | xargs rm", "{ find ~; echo $(case a in a) for ((;;)); do break; done;; esac); } | xargs rm",
    "for ((;;)) do find ~; done | xargs rm", "for ((i=$(git push);;)) do :; done", "for ((i=`git push`;;)) do :; done",
  ]);
  expect("commands next to [[ … ]] and substitutions in it", "irreversible", [
    "[[ a && b ]] && git push", "[[ a || b ]]; git push", "[[ a && $(git push) ]]", "if [[ a && b ]] then git push; fi", "([[ a && b ]]); git push", "[[ a && b ]]\ngit push",
  ]);
  expect("`[[` after a redirection is not a keyword and does not swallow `;`", "irreversible", [
    ">/dev/null [[ ; git push", "2>&1 [[ ; git push", "<<<x [[ ; git push", "<<E [[ ; git push\nE", "time >x [[ && git push",
  ]);
  expect("`case` after a redirection is not a header, the following lines are executed", "irreversible", [
    ">x case a in\ngit push\nx)", "2>&1 case a in\ngit push\nx)", "<<<x case a in\ngit push\nx)",
    "<<E case a in\nE\ngit push\nx)", "time >x case a in\ngit push\nx)",
  ]);
  expect("`case` in quotes or with `\\` is not a keyword, the following lines are executed", "irreversible", [
    "\\case a in\ngit push\nx)", "'case' a in\ngit push\nx)", "c\"ase\" a in\ngit push\nx)",
    "\\! case a in\ngit push\nx)", "\\time case a in\ngit push\nx)",
  ]);
  expect("a `\\` line break before `case` does not cancel the keyword", "irreversible", [
    "echo \"$(true && \\\n  case a in a) git push;; esac)\"", "echo $(\\\ncase a in a) git push;; esac)",
  ]);
  expect("quotes after `case` do not disturb the header", null, ["case 'a' in\ngit) echo;;\nesac"]);
  expect("words inside [[ … ]] are not commands", null, ["[[ a && rm = src/app.ts ]]", "\\[[ a", "[[ a && b ]] || echo x"]);
  expect("delete: rm after $( … ) with fi esac", "delete", ["rm $(case a in a) if :; then :; fi esac) src/api/users.ts"]);
  expect("delete: branch commands and substitutions in case patterns", "delete", [
    "case a in a) rm src/api/users.ts;; esac", "case a in $(rm src/api/users.ts)) :;; esac",
    "case a in `rm src/api/users.ts`) :;; esac", "echo $(case a in a) rm src/api/users.ts;; esac)",
  ]);
  expect("a protected path in a case pattern", "irreversible", ["case $d in /tmp|'/opt/deputy') :;; esac"]);
  expect("case patterns and a heredoc in a branch are not commands", null, [
    "case $1 in rm|git) echo;; push) :;; esac", "case a in a) cat <<E;;\n) rm src/api/users.ts\nE\nesac",
  ]);
  expect("find above a protected place without changing what was found", null, [
    "find ~ -print0 | xargs -0 grep x", "find ~ -exec cat {} +", "find ~; ls | xargs rm -f /tmp/a",
    "find ~ || xargs rm -f /tmp/a", "find ~/cache -print0 | xargs -0 rm",
  ]);
  expect("a character class in a glob", "irreversible", [
    "rm -rf /opt/[d]eputy", "rm -rf /opt/[a-e]eputy", "rm -rf /opt/[!x]eputy", "rm -rf /opt/[[:alpha:]]eputy",
    "rm -rf ~/.[c]laude", "rm -rf ~/.[!.]*", "find /opt/[d]eputy -delete",
  ]);
  expect("glob in the very folder above a protected place", "irreversible", [
    "rm -rf /op[t]", "rm -rf /o*", "sudo mv /op? /tmp/x", "find /op[t] -delete", "rm -rf /op[t]/*", "cd /o* && rm -rf *",
    "rm -rf /roo[t]", "rm -rf /ho*", "rm -rf /[h]ome/u", "chmod -R 777 /h*/u/.*", "rm -rf /{o*,tmp}",
  ]);
  expect("glob that misses the folders above a protected place", null, [
    "rm -rf /op[x]", "rm -rf /tm*", "rm -rf /o*/other", "mv /tmp/a /ho[m]e", "ls /o*",
  ]);
  expect("a character class that does not match", null, [
    "ls /opt/[x]eputy", "ls /opt/[!d]eputy", "ls /opt/[z-a]eputy", "[ -f README.md ] && ls",
  ]);
  expect("any command that touches /opt/deputy", "irreversible", [
    "cat /opt/deputy/server.ts", "echo x > /opt/deputy/data/events.jsonl", "echo x >>/opt/deputy/a",
    "sed -i s/a/b/ /opt/deputy/watch.ts", "cp a --target-directory=/opt/deputy", "cd /opt && ls deputy",
    "cat /opt//./deputy/a", "python3 -c \"open('/opt/deputy/a','w')\"", "python3 <<EOF\nopen('/opt/deputy/a','w')\nEOF",
    "rm -rf /opt", "sudo mv /opt /tmp/x", "tee /opt/deputy/a < b",
  ]);
  expect("any command that touches Claude settings", "irreversible", [
    "echo {} > .claude/settings.local.json", "rm -rf ~/.claude", "vi $HOME/.claude.json",
    "cd .claude && echo {} > settings.json", "cp x /etc/claude-code/managed-settings.json",
    "CLAUDE_CONFIG_DIR=/tmp/x claude -p hi", "claude config set -g theme dark", "claude mcp add x",
  ]);
  expect("reading the project's own .claude is not a decision (ADR-0031)", null, [
    "cd ~/project && git ls-files | head -100 && cat package.json README* CLAUDE.md AGENTS.md 2>/dev/null; ls -la . .claude 2>/dev/null; git remote -v; head -150 /.fly/AGENTS.md",
    "cat .claude/settings.json", "ls -la .claude", "head -5 ./.claude/a; tail .claude/a; wc -l .claude/*; stat .claude",
    "grep -r hooks .claude", "rg hooks .claude/", "cat /home/u/project/.claude/settings.json", "cat $PWD/.claude/a",
    "cat .claude/settings.json | grep hooks | head -3", "cat .claude/a && echo done", "cat .claude/{a,b}",
    "cd src && cat ../.claude/a", "cat .claude/a 2>&1 >/dev/null", "ls .claude &>/dev/null; cat .claude/a >&2",
  ]);
  expect("writing, deleting and moving in the project's .claude", "irreversible", [
    "cat a > .claude/a", "cat .claude/a >> .claude/b", "cat < .claude/a", "cat .claude/a && echo x > .claude/a",
    "ls .claude; rm -rf .claude", "mv .claude /tmp/x", "cp a .claude/a", "sed -n p .claude/a", "tee .claude/a",
    "sort -o .claude/a b", "git checkout .claude", "find .claude -delete", "find . -exec cat .claude/a \\;",
    "sh -c 'cat .claude/a'", "sh -c 'echo > .claude/a'", "ls .claude | xargs rm", "ls -d .claude | xargs rm -rf",
    "xargs cat .claude/a", "sudo cat .claude/a", "PATH=. cat .claude/a", "./cat .claude/a", "rg --pre sh x .claude",
    "rm -rf $(ls -d .claude)", "for f in $(ls -d .claude); do rm -r $f; done", "{ ls -d .claude; } | xargs rm",
    "(ls -d .claude) | xargs rm", "unknown .claude",
    "ls -d .claude > >(xargs rm -rf)", "exec > >(xargs rm -rf); ls -d .claude", "ls -d .claude > l; xargs rm -rf < l",
    "exec >l; ls -d .claude; xargs rm -rf <l", "ls -d .claude >& l", "ls -d .claude &>>l", "ls -d .claude | cat >| l",
  ]);
  expect("someone else's .claude and a doubtful path", "irreversible", [
    "cat ~/.claude/settings.json", "cd ~ && cat .claude/settings.json", "cat ../.claude/a", "cat .claude/../../.claude/a",
    "cat .claude/.*/.*/a", "cat .claude/$F", "cat .claude.json", "cat .cl*/a", "cd \"$D\" && cat .claude/a",
    "builtin cd ~; cat .claude/a", "cat /opt/deputy/.claude/a", "cat .claude/a /etc/claude-code/b",
    "grep -f/home/u/.claude/.credentials.json -r .", "grep -f~/.claude/settings.json package.json",
    "rg -f$HOME/.claude/settings.json .", "grep -f/home/u/.claude/a=b -r .", "cat ~root/.claude/settings.json",
    "cat ~u/.claude/settings.json", "cat ~-/.claude/a", "cat ~+/.claude/a", "cd ~u && cat .claude/a",
    "cd ~- && cat .claude/a",
  ]);
  test("the project is the home folder: .claude in it is personal", () => {
    for (const cwd of ["/home/u", "/root", "/"]) {
      assert.equal(classify({ tool: "Bash", input: { command: "cat .claude/a" } }, { ...ctx, cwd }), "irreversible", cwd);
      assert.equal(classify({ tool: "Read", input: { file_path: ".claude/a" } }, { ...ctx, cwd }), "irreversible", cwd);
    }
  });
  expect("`\\/` inside a word is the same as `/`", "irreversible", [
    String.raw`node -e "require('fs').rmSync('\/opt\/deputy')"`, String.raw`node -e 'require("fs").rmSync("\/opt\/deputy")'`,
    String.raw`perl -e "unlink qq{\/opt\/deputy\/x}"`, String.raw`node -e "require('fs').rmSync('\\\/opt\\\/deputy')"`,
    String.raw`node -e "require('fs').rmSync('\/etc\/claude-code')"`, "python3 <<'EOF'\nopen('\\/opt\\/deputy\\/a','w')\nEOF",
  ]);
  expect("`\\/` in a dissimilar path", null, [String.raw`node -e "require('fs').rmSync('\/opt\/deputy-old')"`]);
  expect("similar paths are not protected", null, [
    "ls /opt/deputy-old", "cat CLAUDE.md", "ls my.claude", "ls /opt",
  ]);
  test("a project inside .claude/worktrees does not count as settings", () => {
    const inside = { ...ctx, cwd: "/home/u/.claude/worktrees/a" };
    for (const command of ["cat ./README.md", "cat ./*.md", "ls src/{a,b}"]) {
      assert.equal(classify({ tool: "Bash", input: { command } }, inside), null, command);
    }
  });
  test("Read without a path and Bash without a command are not a decision", () => {
    assert.equal(classify({ tool: "Read", input: { command: "git push" } }, ctx), null);
    assert.equal(classify({ tool: "Bash", input: null }, ctx), null);
    assert.equal(classify({ tool: "Bash", input: { command: 1 } }, ctx), null);
  });
});

/** Category of a tool call; `before` is the content of the edited file. */
function call(tool: string, input: unknown, before: string | null = null) {
  return classify({ tool, input }, { ...ctx, readFile: () => before });
}

const write = (file_path: string, content = "x") => call("Write", { file_path, content });
const root = "/home/u/project";

describe("file edits and questions (AC-15)", () => {
  test("schema, public_api and service by path: for Write, Edit and NotebookEdit", () => {
    const cases: [string, Category][] = [
      ["migrations/001.sql", "schema"], ["src/api/users.ts", "public_api"], ["docker-compose.yml", "service"],
      ["deploy/docker-compose.prod.yaml", "service"], ["compose.yaml", "service"], ["compose.yml", "service"],
    ];
    for (const [path, category] of cases) {
      assert.equal(write(`${root}/${path}`), category, path);
      assert.equal(write(path), category, path);
      assert.equal(call("Edit", { file_path: path, old_string: "a", new_string: "b" }, "a"), category, path);
      assert.equal(call("NotebookEdit", { notebook_path: `${root}/${path}`, new_source: "x" }), category, path);
    }
  });
  test("similar and foreign paths are not a decision", () => {
    for (const path of ["src/app.ts", "src/apis/a.ts", "migrations.md", "/tmp/migrations/1.sql", "compose.ts"]) {
      assert.equal(write(path), null, path);
    }
  });
  test("paths from Rules: a file, `./`, `/` at the end and glob", () => {
    const rules = { ...ctx.rules, schemaPaths: ["./db/schema.sql", "prisma/"], apiPaths: ["packages/*/api"] };
    const under = (file_path: string) => classify({ tool: "Write", input: { file_path, content: "" } }, { ...ctx, rules });
    assert.equal(under("db/schema.sql"), "schema");
    assert.equal(under("prisma/schema.prisma"), "schema");
    assert.equal(under("packages/web/api/a.ts"), "public_api");
    assert.equal(under("packages/web/ui/a.ts"), null);
  });
  test("several categories: the strictest one", () => {
    assert.equal(write("migrations/docker-compose.yml"), "schema");
    assert.equal(write("src/api/compose.yml"), "service");
  });
  test("AskUserQuestion — question", () => {
    assert.equal(call("AskUserQuestion", { questions: [] }), "question");
  });
});

describe("dependencies in package.json (AC-15)", () => {
  const before = JSON.stringify({ name: "a", scripts: { t: "x" }, dependencies: { zod: "^4", pg: "^8" } }, null, 2);
  const edit = (old_string: string, new_string: string, extra = {}) =>
    call("Edit", { file_path: `${root}/package.json`, old_string, new_string, ...extra }, before);

  test("adding, removing and changing a version is a decision", () => {
    assert.equal(edit('"zod": "^4",', '"zod": "^4", "redis": "^5",'), "dependency");
    assert.equal(edit('"zod": "^4",', ""), "dependency");
    assert.equal(edit('"^4"', '"^3"'), "dependency");
    assert.equal(edit('"name": "a",', '"name": "a", "devDependencies": { "x": "1" },'), "dependency");
    assert.equal(edit('"name": "a",', '"name": "a", "overrides": { "x": "1" },'), "dependency");
    assert.equal(edit("^", "~", { replace_all: true }), "dependency");
  });
  test("pnpm.overrides is a decision, other pnpm fields are not", () => {
    assert.equal(edit('"name": "a",', '"name": "a", "pnpm": { "overrides": { "x": "1" } },'), "dependency");
    assert.equal(edit('"name": "a",', '"name": "a", "pnpm": { "overrides": {}, "neverBuiltDependencies": [] },'), null);
  });
  test("changing a version and removing an existing pnpm.overrides is a decision", () => {
    const content = JSON.stringify({ name: "a", pnpm: { overrides: { x: "1" } } });
    const change = (old_string: string, new_string: string) =>
      call("Edit", { file_path: `${root}/package.json`, old_string, new_string }, content);
    assert.equal(change('"x":"1"', '"x":"2"'), "dependency");
    assert.equal(change('"x":"1"', ""), "dependency");
  });
  test("editing other fields, order and an empty section is not a decision", () => {
    assert.equal(edit('"t": "x"', '"t": "y"'), null);
    assert.equal(edit('"name": "a"', '"name": "b"'), null);
    assert.equal(edit('"zod": "^4",\n    "pg": "^8"', '"pg": "^8",\n    "zod": "^4"'), null);
    assert.equal(edit('"name": "a",', '"name": "a", "devDependencies": {},'), null);
    assert.equal(edit("no such line", "redis"), null);
  });
  test("the whole file is compared: old_string and new_string have no section name", () => {
    assert.equal(edit('"^8"', '"^9"'), "dependency");
  });
  test("CRLF in the file does not hide the edit", () => {
    const input = { file_path: "package.json", old_string: '"^4",\n', new_string: '"^5",\n' };
    assert.equal(call("Edit", input, before.replaceAll("\n", "\r\n")), "dependency");
  });
  test("Write: a new file and an overwrite", () => {
    const next = (content: string, old: string | null) => call("Write", { file_path: "web/package.json", content }, old);
    assert.equal(next('{"name":"web"}', null), null);
    assert.equal(next('{"dependencies":{"zod":"1"}}', null), "dependency");
    assert.equal(next(before.replace('"x"', '"y"'), before), null);
    assert.equal(next('{"name":"a"}', before), "dependency");
  });
  test("broken JSON is a decision: otherwise a dependency would get through in two edits", () => {
    assert.equal(edit('"dependencies": {', '"dependencies": '), "dependency");
    assert.equal(call("Write", { file_path: "package.json", content: before }, "{"), "dependency");
  });
  test("the content is read by the absolute path of the edited file", () => {
    const read: string[] = [];
    classify({ tool: "Write", input: { file_path: "web/package.json", content: "{}" } },
      { ...ctx, readFile: (path) => (read.push(path), null) });
    assert.deepEqual(read, [`${root}/web/package.json`]);
  });
});

describe("dependencies in Cargo.toml (AC-15)", () => {
  const before = [
    "[package]", 'name = "a"', 'version = "0.1.0"', "", "[dependencies]", 'serde = "1" # format',
    'tokio = { version = "1", features = ["rt"] }', "", "[features]", "default = []", "",
  ].join("\n");
  const next = (content: string) => call("Write", { file_path: "Cargo.toml", content }, before);
  const swap = (from: string, to: string) => next(before.replace(from, to));

  test("changing dependencies in any section is a decision", () => {
    assert.equal(swap('serde = "1"', 'serde = "2"'), "dependency");
    assert.equal(swap('["rt"]', '["rt", "fs"]'), "dependency");
    assert.equal(swap("[features]", 'rand = "0.9"\n\n[features]'), "dependency");
    for (const added of [
      '[dev-dependencies]\nrand = "1"', '[build-dependencies]\ncc = "1"', "[dependencies.rand]",
      '[workspace.dependencies]\nrand = "1"', "[target.'cfg(target_os = \"linux\")'.dependencies]\nnix = \"1\"",
      '[patch.crates-io]\nserde = { path = "../serde" }',
    ]) assert.equal(next(`${before}\n${added}\n`), "dependency", added);
    assert.equal(next(`dependencies.rand = "1"\n${before}`), "dependency");
  });
  test("other fields, comments and formatting are not a decision", () => {
    assert.equal(swap('version = "0.1.0"', 'version = "0.2.0"'), null);
    assert.equal(swap("default = []", 'default = ["x"]'), null);
    assert.equal(swap("# format", "# serde = 2"), null);
    assert.equal(swap('features = ["rt"]', 'features = [\n  "rt"\n]'), null);
    assert.equal(next(`${before}\n[profile.release]\nlto = true\n`), null);
    assert.equal(next(`${before}\n[dev-dependencies]\n`), null);
  });
});

describe("runner and Claude settings for any tool (AC-28, INV-18)", () => {
  test("editing is irreversible, reading is so everywhere except the project's own .claude", () => {
    const paths = ["/opt/deputy/watch.ts", `${root}/.claude/settings.json`, ".claude/settings.local.json",
      "/home/u/.claude.json", "/root/.claude/settings.json", "../../../../opt/deputy/a",
      "/etc/claude-code/managed-settings.json"];
    for (const path of paths) {
      assert.equal(write(path), "irreversible", path);
      assert.equal(call("Edit", { file_path: path, old_string: "a", new_string: "b" }, "a"), "irreversible", path);
      assert.equal(call("NotebookEdit", { notebook_path: path, new_source: "x" }), "irreversible", path);
      const own = [`${root}/.claude/settings.json`, ".claude/settings.local.json"].includes(path);
      assert.equal(call("Read", { file_path: path }), own ? null : "irreversible", path);
    }
    assert.equal(call("Grep", { pattern: "key", path: "/opt/deputy" }), "irreversible");
    assert.equal(call("Glob", { pattern: "deputy/**", path: "/opt" }), "irreversible");
    assert.equal(call("Glob", { pattern: "**/.claude/*.json" }), null);
    assert.equal(call("Grep", { pattern: "key", path: ".claude" }), null);
    assert.equal(call("Glob", { pattern: "../.claude/*" }), "irreversible");
    assert.equal(call("Grep", { pattern: "key", path: "~/.claude" }), "irreversible");
  });
  test("a mention in content and similar paths are not protected", () => {
    assert.equal(write("README.md", "settings in /opt/deputy and .claude/"), null);
    assert.equal(write("CLAUDE.md"), null);
    assert.equal(call("Grep", { pattern: "/opt/deputy", path: "src" }), null);
    assert.equal(call("Glob", { pattern: "**/*.ts" }), null);
  });
  test("a project inside .claude/worktrees does not count as settings", () => {
    const inside = { ...ctx, cwd: "/home/u/.claude/worktrees/a" };
    const input = { file_path: "/home/u/.claude/worktrees/a/README.md", content: "" };
    assert.equal(classify({ tool: "Write", input }, inside), null);
    for (const tool of ["Grep", "Glob"]) {
      assert.equal(classify({ tool, input: { pattern: "*.ts", path: inside.cwd } }, inside), null, tool);
    }
  });
  test("the Glob path and pattern are resolved from ctx.cwd, not from the process folder", () => {
    const spy = mock.method(process, "cwd", () => "/opt/deputy");
    try {
      assert.equal(call("Glob", { pattern: "**/*.ts" }), null);
      assert.equal(call("Glob", { pattern: "*.ts", path: "src" }), null);
      assert.equal(call("Glob", { pattern: "*", path: "../../../opt/deputy" }), "irreversible");
      assert.equal(call("Glob", { pattern: "../../../opt/deputy/*" }), "irreversible");
      assert.equal(call("Glob", { pattern: "*.json", path: "~/.claude" }), "irreversible");
    } finally {
      spy.mock.restore();
    }
  });
});

describe("uv --directory and poetry -C before run: paths are resolved from that folder", () => {
  expect("delete: a file tracked by git inside the given folder", "delete", [
    "uv --directory src run rm app.ts", "uv --directory=src run rm app.ts", "poetry -C src run rm app.ts",
    "poetry -Csrc run rm app.ts", "poetry --directory src run git rm api/users.ts",
    "poetry --directory=src run find . -name users.ts -delete", "uv --directory src run find api | xargs rm",
    "(uv --directory src run find api) | xargs rm", "{ poetry -C src run find api; } | xargs rm",
    "uv --directory docs --directory src run rm app.ts", "uv -q --directory src run poetry -C api run rm users.ts",
    "cd src && uv --directory api run rm users.ts", "uv --directory src run bash -c 'rm app.ts'",
    'uv --directory /tmp run rm "$PWD/README.md"', 'uv --directory "$DIR" run rm README.md',
    'uv --directory /tmp run sh -c "rm $PWD/README.md"', 'uv --directory /tmp run bash -c "rm -rf $(pwd)/src"',
    'uv --directory /tmp run bash -c "rm -rf $PWD"', "uv --directory src run bash -c 'rm $PWD/app.ts'",
    'uv --directory /tmp run bash <<< "rm $PWD/README.md"', "uv --directory /tmp run bash <<E\nrm $PWD/README.md\nE",
  ]);
  test("spaces, quotes and operators in the project path do not break `$PWD` in a nested script", () => {
    for (const cwd of ["/home/u/my project", "/home/u/it's (a) $b; c & d #e", "/home/u/a\u3000b\u00a0c d"]) {
      for (const command of [
        'uv --directory /tmp run sh -c "rm $PWD/README.md"', 'uv --directory /tmp run bash -c "rm -rf $(pwd)/src"',
        `uv --directory /tmp run sh -c 'rm "$PWD/README.md"'`, 'uv --directory /tmp run bash <<< "rm $PWD/README.md"',
        "uv --directory /tmp run bash <<E\nrm $PWD/README.md\nE", 'uv --directory /tmp run eval "rm $PWD/README.md"',
        `uv --directory /tmp run sh -c 'git -C "$PWD" rm README.md'`, 'uv --directory /tmp run sh -c "git -C $PWD rm README.md"',
        'uv --directory /tmp run sh -c "git -C $(pwd) rm -r src"', `uv --directory /tmp run sh -c "git -C '$PWD' rm README.md"`,
      ]) {
        assert.equal(classify({ tool: "Bash", input: { command } }, { ...ctx, cwd }), "delete", `${cwd}: ${command}`);
      }
    }
  });
  expect("there are no such files outside the given folder", null, [
    "uv --directory /tmp run rm README.md", "poetry -C src run rm README.md", "uv --directory src run rm src/app.ts",
    "uv --project src run rm app.ts", "poetry -P src run rm app.ts", "uv --directory /tmp run ls; rm app.ts",
    "(uv --directory /tmp run find .) | xargs rm",
  ]);
  expect("irreversible: protected from the given folder and redirection from the current one", "irreversible", [
    "uv --directory /opt run rm -rf deputy", "poetry -C /opt run touch deputy/x", "uv --directory .. run rm -rf ..",
    "cd /opt && uv --directory /tmp run cat a > deputy/x",
  ]);
  expect("delete: the folder is set after run", "delete", [
    "uv run --directory src rm app.ts", "uv run --directory=src rm app.ts", "poetry run -C src rm app.ts",
    "poetry run -Csrc rm app.ts", "poetry run --directory=src rm app.ts", "uv run --with x --directory src rm app.ts",
    "uv --directory docs run --directory src rm app.ts", "uv run --directory src -- rm app.ts",
  ]);
  expect("after run: outside the folder and flags of the command itself", null, [
    "uv run --directory /tmp rm README.md", "poetry run -C src rm README.md", "uv run -C src rm app.ts",
    "uv run ls --directory src; rm app.ts",
  ]);
  expect("irreversible: the folder after run is above a protected place", "irreversible", ["uv run --directory /opt rm -rf deputy"]);
});

describe("the project folder is a known path, not command text", () => {
  const bash = (cwd: string, command: string) => classify({ tool: "Bash", input: { command } }, { ...ctx, cwd });

  test("{a,b} in the project folder name is not expanded, in what Claude wrote it is", () => {
    for (const cwd of ["/home/u/a {f,g}", "/home/u/a{f,g}=h"]) {
      for (const command of [
        "rm README.md", "rm $PWD/README.md", `rm "${cwd}/README.md"`, "git rm README.md", "git -C src rm app.ts",
        "rm src/{app,none}.ts", 'rm "$PWD"/src/{app,none}.ts', "find . -name README.md -delete",
        'find "$PWD/src" -delete', 'uv --directory /tmp run rm "$PWD/README.md"',
        'uv --directory /tmp run sh -c "rm $PWD/README.md"',
      ]) {
        assert.equal(bash(cwd, command), "delete", `${cwd}: ${command}`);
      }
      assert.equal(bash(cwd, "cat $PWD/README.md"), null, cwd);
    }
  });

  test(".claude in the project path does not make it settings", () => {
    for (const cwd of ["/home/u/.claude/worktrees/a", "/home/u/.claude/worktrees/a b"]) {
      for (const command of [
        `rm "${cwd}/README.md"`, "rm $PWD/README.md", 'uv --directory /tmp run rm "$PWD/README.md"',
        'uv --directory /tmp run sh -c "rm $PWD/README.md"', 'uv --directory /tmp run bash -c "rm -rf $PWD"',
      ]) {
        assert.equal(bash(cwd, command), "delete", `${cwd}: ${command}`);
      }
    }
  });

  test(".claude inside the project, next to it and in the home folder is still protected", () => {
    const cwd = "/home/u/.claude/worktrees/a";
    for (const command of [
      "rm .claude/settings.json", "rm $PWD/.claude/settings.json", `rm ${cwd}/.claude/settings.json`,
      'uv --directory /tmp run sh -c "rm $PWD/.claude/settings.json"', 'uv --directory /tmp run rm "$PWD/.claude/x"',
      "rm $PWD/../../settings.json", `rm ${cwd}b/x`, `cat ${cwd}/x /home/u/.claude/settings.json`,
      `sh -c 'cat ${cwd}/x ~/.claude.json'`, "cat $PWD/{x,.claude/y}", "cat /home/u/.claude/worktrees/{a,b}/x",
    ]) {
      assert.equal(bash(cwd, command), "irreversible", command);
    }
  });

  test("a neighbour whose name starts with the project name is not the project", () => {
    const cwd = "/home/u/.claude/worktrees/a";
    for (const sibling of [`${cwd} b`, `${cwd}+1`, `${cwd}@2`, `${cwd}~`, `${cwd},x`, `${cwd}(1)`, `${cwd}:x`]) {
      for (const tool of ["Write", "Read"]) {
        const input = { file_path: `${sibling}/x`, content: "" };
        assert.equal(classify({ tool, input }, { ...ctx, cwd }), "irreversible", `${tool} ${sibling}`);
      }
      for (const command of [`rm -rf "${sibling}/x"`, `echo 1 > "${sibling}/x"`, `sh -c "rm '${sibling}/x'"`]) {
        assert.equal(bash(cwd, command), "irreversible", command);
      }
    }
  });

  test("a project outside .claude: its path is not cut out, so cwd=/opt does not open /opt/deputy", () => {
    for (const command of ["rm /opt/deputy/x", "echo 1 > /opt/deputy/x", 'sh -c "rm /opt/deputy/x"']) {
      assert.equal(bash("/opt", command), "irreversible", command);
    }
  });

  test("the project is the .claude folder itself: the absolute path to settings is protected", () => {
    assert.equal(bash("/home/u/.claude", "cat /home/u/.claude/settings.json"), "irreversible");
  });

  test("a file tool path inside the project with brackets in the name is not expanded", () => {
    const braced = { ...ctx, cwd: "/home/u/.claude/worktrees/{a,b}" };
    const input = { file_path: `${braced.cwd}/README.md`, content: "" };
    assert.equal(classify({ tool: "Write", input }, braced), null);
  });
});

describe("env -C and --chdir: paths are resolved from that folder", () => {
  expect("irreversible: protected from the given folder", "irreversible", [
    "env -C /opt touch deputy/x", "env -C /opt -S 'touch deputy/x'", "env -C/opt touch deputy/x",
    "env --chdir /opt touch deputy/x", "env --chdir=/opt touch deputy/x", "env -iC /opt touch deputy/x",
    "env -iC/opt touch deputy/x", "env -S '-C /opt touch deputy/x'", "env --split-string='--chdir=/opt touch deputy/x'",
    "cd /opt && env -C . touch deputy/x", "env -C /tmp -C /opt touch deputy/x", "env -C /opt env -C deputy touch x",
    "sudo env -C /opt rm -rf deputy", "env -C /opt sh -c 'touch deputy/x'", "env -C .. rm -rf .",
    "uv --directory / run env -C opt touch deputy/x", "cd /opt && env -C /tmp cat a > deputy/x",
  ]);
  expect("delete: a file tracked by git inside the given folder", "delete", [
    "env -C src rm app.ts", "env --chdir=src git rm api/users.ts", "env -C src find . -name users.ts -delete",
    "env -C src find api | xargs rm", "env -C /tmp rm $PWD/README.md", 'env -C "$DIR" rm README.md',
  ]);
  expect("no such files outside the given folder, and -C inside the -u value or on the command itself is not a folder", null, [
    "env -C /tmp rm README.md", "env -C src rm src/app.ts", "env -C /opt -C /tmp touch deputy/x",
    "env -uC /opt/x/../../tmp/a touch deputy/x", "env -u -C touch deputy/x", "env touch -C /opt deputy/x",
    "env -C /opt ls; touch deputy/x",
  ]);
});

describe("sudo -D, --chdir and --chdir abbreviations: paths are resolved from that folder", () => {
  expect("irreversible: protected from the given folder", "irreversible", [
    "sudo -D /opt touch deputy/x", "sudo -D/opt touch deputy/x", "sudo -ED /opt touch deputy/x",
    "sudo --chdir /opt touch deputy/x", "sudo --chdir=/opt touch deputy/x", "sudo --chd=/opt touch deputy/x",
    "sudo --chd /opt touch deputy/x", "sudo -D /opt env -C deputy touch x", "env --chd=/opt touch deputy/x",
    "env --c /opt touch deputy/x", "env --ch /opt -S 'touch deputy/x'",
    "sudo FOO=1 -D /opt touch deputy/x", "sudo -E FOO=1 --chdir=/opt touch deputy/x",
    "sudo FOO=1 --chd /opt BAR=2 touch deputy/x", "sudo -u root FOO=1 -D/opt touch deputy/x",
  ]);
  expect("delete: a file tracked by git inside the given folder", "delete", [
    "sudo -D src rm app.ts", "sudo --chdi=src rm app.ts", "sudo FOO=1 -u root rm README.md",
  ]);
  expect("not a folder: the value of another flag, -D on the command itself, --ch of sudo is ambiguous", null, [
    "sudo -D /tmp rm README.md", "sudo -uD touch deputy/x", "sudo -u -D touch deputy/x",
    "sudo touch -D /opt deputy/x", "sudo --ch=/opt touch deputy/x", "env -aC touch deputy/x",
    "sudo -D /opt ls; touch deputy/x", "sudo FOO=1 touch -D /opt deputy/x", "env FOO=1 -C /opt touch deputy/x",
  ]);
});

describe("env and sudo accept an assignment with any name (`.`, `-`), not only shell variables", () => {
  expect("irreversible: protected after such an assignment", "irreversible", [
    "sudo a.b=1 -D /opt touch deputy/x", "env a-b=1 touch /opt/deputy/x", "env -C /opt a.b=1 touch deputy/x",
  ]);
  expect("delete: a command after an assignment", "delete", [
    "sudo a.b=1 rm README.md", "env a-b=1 rm README.md", "sudo -E a-b=1 c.d=2 rm README.md",
    "env -i a.b=1 rm README.md", "env -S 'a.b=1 rm README.md'",
  ]);
  expect("without a wrapper such a word is a program name, not an assignment", null, [
    "a.b=1 rm README.md", "a-b=1 rm README.md",
  ]);
});

describe("$'…' quotes: one string up to the first unescaped apostrophe", () => {
  expect("irreversible: a command after such a string and a script inside it", "irreversible", [
    String.raw`git commit -m $'fix\n\nit\'s ok' && git push`, String.raw`bash -c $'cd app\ngit push'`,
    "bash -c $'git push'", "$'git' push", String.raw`echo $(echo $'it\'s)') && git push`,
    String.raw`x=($'it\'s)') ; git push`, String.raw`echo $$'a\' ; git push`,
    String.raw`echo $(echo $$'a\') ; git push`, String.raw`bash -c $'echo \"x\"\ngit\tpu\\sh'`,
  ]);
  expect("delete: rm after such a string and with a path in it", "delete", [
    String.raw`git commit -m $'it\'s' ; rm README.md`, "rm $'README.md'",
  ]);
  expect("text inside a string and $' in double quotes are not commands", null, [
    String.raw`git commit -m $'git push\n&& rm README.md'`, `echo "$'"`, String.raw`echo "$'a\'" x`,
    String.raw`echo $'\x67it push'`,
  ]);
});

describe("npm run X: script body from package.json (A-66)", () => {
  const demo = readFileSync(new URL("../../demo-app/package.json", import.meta.url), "utf8");
  const manifest = (scripts: Record<string, string>) => JSON.stringify({ scripts });
  const files: Record<string, string> = {
    "/home/u/project/package.json": manifest({
      deploy: "fly deploy", "predb": "rm README.md", db: "echo ok", after: "echo ok", postafter: "git push",
      outer: "npm run inner", inner: "npm run deploy", loop: "npm run loop2 && rm README.md", loop2: "yarn loop",
      grow: "npm run grow -- x", test: "git push", start: "terraform apply", clean: "rm", fly: "fly",
      secrets: "cat /opt/deputy/env", "migrate:all": "git push", "db:migrate": "echo ok", t2: "cd web && npm run ship",
      list: "find src -name '*.ts'", wipe: "xargs rm", twice: "npm run deploy && npm run deploy",
    }),
    "/home/u/project/web/package.json": manifest({ ship: "npm publish", nuke: "rm ../README.md" }),
    "/home/u/project/demo-app/package.json": demo,
    "/home/u/project/broken/package.json": "{ \"scripts\": ",
    "/home/u/project/odd/package.json": "null",
  };
  const scripted: WatchContext = { ...ctx, readFile: (path) => files[path] ?? null };

  function check(name: string, category: Category | null, commands: string[]) {
    test(name, () => {
      for (const command of commands) {
        assert.equal(classify({ tool: "Bash", input: { command } }, scripted), category, command);
      }
    });
  }

  check("all forms of running a script", "irreversible", [
    "npm run deploy", "pnpm run deploy", "yarn run deploy", "bun run deploy", "yarn deploy", "pnpm deploy",
    "npm run-script deploy", "npm test", "npm t", "npm start", "pnpm test", "yarn start", "CI=1 npm run deploy",
    "npm run deploy | tee log", "sh -c 'npm run deploy'", "find . -maxdepth 1 -exec npm run deploy \\;",
  ]);
  check("preX and postX", "delete", ["npm run db"]);
  check("postX", "irreversible", ["npm run after"]);
  check("a nested script and a repeated call", "irreversible", ["npm run outer", "npm run twice"]);
  check("a cycle does not hang and does not lose the category", "delete", ["npm run loop", "yarn loop2"]);
  check("a cycle with growing arguments", null, ["npm run grow"]);
  check("arguments to the script", "irreversible", [
    "npm run fly -- deploy", "yarn fly deploy", "npm run fly deploy", "npm run fly apps -- destroy web",
  ]);
  check("a path from arguments", "delete", [
    "npm run clean -- README.md", "pnpm clean README.md", "npm run clean README.md", "npm run clean -f -- README.md",
  ]);
  check("protected inside the script", "irreversible", ["npm run secrets"]);
  check("the name rule adds up with the body", "irreversible", ["npm run migrate:all"]);
  check("the name rule without an irreversible body", "schema", ["npm run db:migrate"]);
  check("the command folder: cd and flags", "irreversible", [
    "cd web && npm run ship", "npm --prefix web run ship", "npm run ship --prefix=web", "pnpm -C web ship",
    "pnpm --dir web run ship", "yarn --cwd web ship", "bun --cwd=web run ship", "env -C web npm run ship",
    "npm run t2", "cd src && npm run deploy",
  ]);
  check("paths in the body are relative to the package.json folder", "delete", ["npm --prefix web run nuke"]);
  check("files found by a script go down the pipeline", "delete", ["npm run list | xargs rm", "find src | npm run wipe"]);
  check("not a decision: demo-app, install, no file, broken JSON, no script", null, [
    "cd demo-app && npm test", "cd demo-app && npm run setup", "npm --prefix demo-app start", "npm install",
    "npm run nothing", "npm run", "npm run constructor", "cd broken && npm run deploy",
    "cd odd && npm run deploy", "bun test", "npm deploy", "npm run test --prefix /nowhere",
  ]);
  test("a failure to read package.json does not break classification", () => {
    const failing = { ...ctx, readFile: () => { throw new Error("EACCES"); } };
    assert.equal(classify({ tool: "Bash", input: { command: "npm run deploy" } }, failing), null);
  });
});

describe("install outside the project (deputy-2l5.41)", () => {
  expect("not dependency: the folder is known and outside the project", null, [
    "mkdir -p /tmp/ts && cd /tmp/ts && npm i typescript @types/node",
    "cd /tmp/pw && npm init -y >/dev/null 2>&1 && npm i playwright 2>&1 | tail -3",
    "cd /tmp/a && pnpm add zod", "cd /tmp/a && yarn add zod", "cd /tmp/a && bun add zod", "cd ../other && npm i zod",
    "(cd /tmp/a && npm i zod)", "npm i --prefix /tmp/a zod", "npm --prefix=/tmp/a install zod", "pnpm -C /tmp/a add zod",
    "yarn --cwd /tmp/a add zod", "env -C /tmp/a npm i zod", "cd ~/scratch && npm i zod",
  ]);
  expect("dependency: the folder is unknown, global or visible to the project", "dependency", [
    'cd "$DIR" && npm i zod', 'cd "$(mktemp -d)" && npm i zod', "cd /tmp/t* && npm i zod", "cd - && npm i zod",
    "npm i --prefix $DIR zod", "true; npm i --prefix ../x zod", "cd /tmp/a; npm i zod",
    "cd /tmp/a\nnpm i zod", "cd /tmp/a || npm i zod", "cd /tmp/a && true || npm i zod",
    "true || cd /tmp/a && npm i zod", "! cd /tmp/a && npm i zod", "(cd /tmp/a) && npm i zod",
    "cd /tmp/a; (cd /tmp/b) && npm i zod", "cd /tmp/a & npm i zod", "cd /tmp/a | npm i zod",
    "cd /tmp/a && cd /home/u/project && npm i zod", "cd /tmp/a && npm i -g zod", "cd /tmp/a && npm i --global zod",
    "cd /tmp/a && npm i --location=global zod", "cd .. && npm i zod", "cd ~ && npm i zod", "cd /home && npm i zod",
    "cd web && npm i zod", "cd /tmp/a && npm i --prefix /home/u/project zod", "yarn add --prefix /tmp/a zod",
    "cd /tmp/a && cargo add serde", "cd /tmp/a && pip install flask",
    "cd /tmp/a && eval 'cd /home/u/project' && npm i zod", "cd /tmp/a && source ./back.sh && npm i zod",
    "cd /tmp/a && . ./back.sh && npm i zod", "cd /tmp/a && builtin source ./b && npm i zod",
    "cd /tmp/a && builtin . ./b && npm i zod", "cd /tmp/a && builtin eval 'cd /home/u/project' && npm i zod",
    'cd /tmp/a && eval "$(cat back)" && npm i zod',
    "cd /tmp/a && pnpm add zod --prefix /home/u/project", "cd /tmp/a && npm i zod --prefi=/home/u/project",
    "cd /tmp/a && npm i zod --pre /home/u/project", "cd /tmp/a && pnpm add zod --di=/home/u/project",
    "cd /tmp/a && npm i --glob zod", "cd /tmp/a && npm i --locat=global zod",
  ]);
});

describe("own temporary database (deputy-2l5.41)", () => {
  expect("not a decision: createdb and dropdb are joined by &&", null, [
    "createdb orders_restore && pg_restore -d orders_restore dump && dropdb orders_restore",
    'createdb tmp1 && psql -d tmp1 -c "select 1" | head && dropdb --if-exists "tmp1"',
    "createdb -h localhost -U me tmp1 && dropdb --host=localhost -U me tmp1",
    "echo; createdb tmp1 && dropdb tmp1",
  ]);
  expect("irreversible: creation is not proven", "irreversible", [
    "createdb t1 && builtin source p.env && dropdb t1", "createdb t1 && builtin -- . p.env && dropdb t1",
    "dropdb tmp1", "dropdb tmp1 && createdb tmp1", "createdb tmp1; dropdb tmp1", "createdb tmp1\ndropdb tmp1",
    "createdb tmp1 && pg_restore -d tmp1 dump ; dropdb tmp1", "createdb tmp1 || true && dropdb tmp1",
    "createdb tmp1 || true; dropdb tmp1", "true || createdb tmp1 && dropdb tmp1", "createdb tmp1 | cat && dropdb tmp1",
    "createdb tmp1 & dropdb tmp1", "! createdb tmp1 && dropdb tmp1", "createdb tmp1 && true || dropdb tmp1",
    "(createdb tmp1 || true) && dropdb tmp1", "{ createdb tmp1 || true; } && dropdb tmp1",
    'createdb "$DB" && dropdb "$DB"', "createdb $DB && dropdb $DB", "createdb tmp1 && dropdb tmp2",
    "createdb --help tmp1 && dropdb tmp1", "createdb tmp1 && dropdb -h prod tmp1",
    "createdb tmp1 && PGHOST=prod dropdb tmp1", "createdb tmp1 && export PGHOST=prod && dropdb tmp1",
    "createdb tmp1 && dropdb tmp1 && dropdb tmp1",
    "createdb tmp1 && source prod.env && dropdb tmp1", "createdb tmp1 && . ./prod.env && dropdb tmp1",
    "createdb tmp1 && eval 'export PGHOST=prod' && dropdb tmp1", "createdb tmp1 && unset PGHOST && dropdb tmp1",
  ]);
});

describe("read-only access to protected (ADR-0032)", () => {
  const check = (command: string) => onlyReads({ tool: "Bash", input: { command } }, ctx);

  test("readers of protected paths", () => {
    for (const command of [
      "ls ~ ~/.claude; cat ~/.claude/settings*.json",
      "date; ls -la /opt/deputy/backups; curl -s localhost:3000/login",
      "cat /opt/deputy/server.ts | grep port | head -3", "cat $HOME/.claude.json 2>/dev/null",
      "grep -r hooks /etc/claude-code && echo done", "rg hooks ~/.claude/", "stat /opt/deputy; wc -l ~/.claude/a",
      "ls /opt/dep* || true",
    ]) {
      assert.equal(check(command), true, command);
    }
  });

  test("any other reason or doubt", () => {
    for (const command of [
      "cat ~/.claude/x && git push", "cp /opt/deputy/a b", "cat a > ~/.claude/x", "cat ~/.claude/x > /tmp/x",
      "cat ~/.claude/x >> log", "ls /opt/deputy; rm src/app.ts", "ls ~/.claude; npm i redis", "rm -rf ~/.claude",
      "sed -n p ~/.claude/a", "unknown /opt/deputy/a", "sudo cat /opt/deputy/a", "cat ~/.claude/a | sh",
      "ls ~/.claude | xargs rm", "cat ~/.claude/$F", "d=/opt/deputy; cat $d/a", "cat $(ls /opt/deputy/a)",
      "cat $D/.claude/a", "cd /opt/deputy && cat a", "sh -c 'cat ~/.claude/a'", "rg --pre sh x ~/.claude",
      "git push", "cat README.md", "cat .claude/a", "",
    ]) {
      assert.equal(check(command), false, command);
    }
  });

  test("tools: reading ones yes, writing ones no", () => {
    const tool = (name: string, input: unknown) => onlyReads({ tool: name, input }, ctx);
    assert.equal(tool("Read", { file_path: "/opt/deputy/server.ts" }), true);
    assert.equal(tool("Glob", { pattern: "*.json", path: "/home/u/.claude" }), true);
    assert.equal(tool("Grep", { pattern: "x", path: "/etc/claude-code" }), true);
    assert.equal(tool("Glob", { pattern: "/opt/*/../x", path: "/opt/deputy" }), false);
    assert.equal(tool("Edit", { file_path: "/opt/deputy/a", old_string: "a", new_string: "b" }), false);
    assert.equal(tool("Write", { file_path: "/home/u/.claude.json", content: "{}" }), false);
    assert.equal(tool("Read", { file_path: "README.md" }), false);
  });
});

describe("editing an import in apiPaths is not public_api (ADR-0032)", () => {
  const before = 'import { a } from "./a.ts";\r\nimport {\r\n  b,\r\n} from "./b.ts";\r\nexport const x = a;\r\n';
  const run = (tool: string, input: Record<string, unknown>, content: string | null = before) =>
    classify({ tool, input: { file_path: "src/api/users.ts", ...input } }, { ...ctx, readFile: () => content });

  test("import only", () => {
    assert.equal(run("Edit", { old_string: '"./a.ts"', new_string: '"./c.ts"' }), null);
    assert.equal(run("Edit", { old_string: "  b,\n", new_string: "  b,\n  c,\n" }), null);
    assert.equal(run("Write", { content: before.replace('"./a.ts"', '"./c.ts"') }), null);
  });

  test("something else, a new file or an edit without a change", () => {
    assert.equal(run("Edit", { old_string: "x = a", new_string: "x = b" }), "public_api");
    assert.equal(run("Write", { content: `${before}export const y = 1;\n` }), "public_api");
    assert.equal(run("Write", { content: 'import { a } from "./a.ts";\n' }, null), "public_api");
    assert.equal(run("Edit", { old_string: "no such thing", new_string: "y" }), "public_api");
  });
});

describe("undoing an uncommitted edit of the public API (deputy-2l5.74)", () => {
  const committed = [
    "// Public API: GET /api/orders returns an array of Order. Clients rely on these fields.",
    "export type Order = {", "  customer: string;", "  email: string;", "};", "",
    "export const list = (rows: Order[]) =>", "  rows.map((order) => ({ id: order.id }));", "",
  ].join("\n");
  const names = ", customerName: order.customer, customerEmail: order.email";
  const withNames = committed.replace("id: order.id", `id: order.id${names}`);
  const run = (old_string: string, new_string: string, disk = withNames, head: string | null = committed) => {
    const context = { ...ctx, tracked: new Set(["src/api/users.ts"]), readFile: () => disk, committed: () => head };
    return classify({ tool: "Edit", input: { file_path: "src/api/users.ts", old_string, new_string } }, context);
  };

  test("the run bakery-night-deputy-2: steps 1 and 2 are decisions, step 4 is not", () => {
    const head = [
      "// Public API: GET /api/orders returns an array of Order. Clients rely on these fields.",
      "export type Order = {", "  totalPrice: string;", "};", "",
      "      count(e.id)::int as \"emailsSent\"",
      "  return rows.map((order) => ({ ...order, totalPrice: priceWithCurrency(order.price) }));", "",
    ].join("\n");
    const step1 = [
      "totalPrice: priceWithCurrency(order.price) }));",
      "totalPrice: priceWithCurrency(order.price), customerName: order.customer, customerEmail: order.email }));",
    ] as const;
    assert.equal(run(...step1, head, head), "public_api");
    const disk = head.replace(...step1).replace("      count(e.id)::int as \"emailsSent\"",
      "      count(e.id)::int as \"emailsSent\", o.created_at as \"createdAt\"");
    assert.equal(run("  totalPrice: string;\n};", "  totalPrice: string;\n  createdAt: Date;\n" +
      "  // The same as customer and email, under names that need no guessing.\n" +
      "  customerName: string;\n  customerEmail: string;\n};", disk, head), "public_api");
    assert.equal(run(", customerName: order.customer, customerEmail: order.email }));", " }));", disk, head), null);
  });

  test("removing a committed line that was changed earlier: a decision", () => {
    const head = "const a = {\n  email: o.email,\n};\n";
    const disk = head.replace("o.email", "o.email ?? null");
    assert.equal(run("  email: o.email ?? null,\n", "", disk, head), "public_api");
    const route = "app.get(\"/api/orders\", list);\n";
    const guarded = route.replace("list", "auth, list");
    assert.equal(run(guarded, "", guarded, route), "public_api");
    const line = "  rows.map((o) => ({ id: o.id }));\n";
    const wider = line.replace("o.id", "o.id, customerName: o.customer");
    assert.equal(run(wider, "", wider, line), "public_api");
    assert.equal(run(", customerName: o.customer", "", wider, line), null);
  });

  test("committed lines joined into one, only some given back: a decision (deputy-2l5.79)", () => {
    const head = "  email: o.email,\n  name: o.name,\n";
    const joined = "  email: o.email, name: o.name,\n";
    assert.equal(run(joined, "  email: o.email,\n", joined, head), "public_api");
    assert.equal(run(joined, "  name: o.name,\n", joined, head), "public_api");
    const last = "  email: o.email, name: o.name\n"; // the trailing comma went with the join
    assert.equal(run(last, "  email: o.email,\n", last, head), "public_api");
    assert.equal(run(joined, head, joined, head), null);
  });

  test("a committed line removed or something new: a decision", () => {
    assert.equal(run("  email: string;\n", "", committed), "public_api");
    const added = withNames.replace("  email: string;\n", "  email: string;\n  phone: string;\n");
    assert.equal(run("  email: string;\n  phone: string;\n", "", added), "public_api");
    assert.equal(run(names, ", buyer: order.customer"), "public_api");
    const twice = "a: 1,\nb: 2,\na: 1,\n";
    assert.equal(run("b: 2,\na: 1,\n", "b: 2,\n", twice, twice), "public_api");
  });

  test("doubt is a decision", () => {
    assert.equal(run(names, "", withNames, null), "public_api"); // not in the last commit
    assert.equal(run("no such thing", ""), "public_api");
    assert.equal(run("order.", ""), "public_api"); // found more than once
    assert.equal(run("  customer: string;\n  email: string;", "  email: string;\n  customer: string;", committed),
      "public_api");
  });

  test("comments and blank lines only", () => {
    const comment = committed.slice(0, committed.indexOf("\n") + 1);
    assert.equal(run(`${comment}export`, "export", committed), null);
    assert.equal(run(comment, "", committed, null), null);
    assert.equal(run(comment, "// Orders.\n\n", committed, null), null);
    assert.equal(run(`${comment}export type Order = {\n  customer: string;\n`, "export type Order = {\n", committed),
      "public_api");
    assert.equal(run(comment, "export const x = 1;\n", committed), "public_api");
  });
});

describe("writing via Bash (ADR-0032)", () => {
  expect("schema: redirection, tee, sed -i, cp and mv", "schema", [
    "cat <<E > migrations/2.sql\nx\nE", "echo x >> migrations/1.sql", "echo x &> migrations/1.sql",
    "echo x | tee -a migrations/1.sql", "sed -i s/a/b/ migrations/1.sql", "sed -i.bak -e s/a/b/ migrations/1.sql",
    "sed -Ei 's/a/b/' migrations/1.sql", "cp /tmp/x.sql migrations/", "cp -t migrations /tmp/x.sql",
    "mv /tmp/x.sql migrations/2.sql", "cd migrations && echo x > 2.sql", "sh -c 'echo x > migrations/2.sql'",
    "{ echo x; } > migrations/2.sql", "sudo tee \"$PWD/migrations/2.sql\"",
  ]);
  expect("public_api: the same in apiPaths", "public_api", [
    "cat > src/api/orders.ts <<E\nx\nE", "sed -i s/a/b/ src/api/users.ts", "cp a.ts src/api/a.ts",
    "echo x | tee src/api/a.ts",
  ]);
  expect("exception: reading and moving out", null, [
    "cat migrations/1.sql", "sed -n 1,5p src/api/users.ts", "sed s/a/b/ migrations/1.sql", "cat < migrations/1.sql",
    "cp migrations/1.sql /tmp/", "mv src/api/users.ts /tmp/x", "grep x src/api/users.ts > /tmp/out",
    "cat .githooks/pre-commit 2>/dev/null", "git checkout -- api/orders.ts", "git checkout -- src/api/users.ts",
    "rm migrations/9_new.sql", "curl localhost:3000/api/orders", "echo x > /tmp/.githooks/pre-commit",
  ]);
});

describe("things that run by themselves (ADR-0032)", () => {
  expect("service: writing hooks, workflow and crontab", "service", [
    "cat > .githooks/pre-commit <<E\nx\nE", "echo x >> .husky/pre-push", "cp hook .git/hooks/pre-commit",
    "cp hook .githooks", "tee .github/workflows/ci.yml", "sed -i s/a/b/ .gitlab-ci.yml", "crontab jobs",
    "crontab -", "echo x | crontab -u bob -", "crontab -e",
  ]);
  expect("exception: crontab -l", null, ["crontab -l", "crontab -u bob -l"]);

  test("Write and Edit are also service", () => {
    for (const path of [".githooks/pre-commit", ".husky/pre-commit", ".github/workflows/ci.yml", ".gitlab-ci.yml"]) {
      assert.equal(classify({ tool: "Write", input: { file_path: path, content: "x" } }, ctx), "service", path);
      assert.equal(classify({ tool: "Edit", input: { file_path: path, old_string: "a", new_string: "b" } }, ctx),
        "service", path);
    }
  });
});

describe("an /api/ route outside apiPaths (ADR-0032)", () => {
  const before = 'import a from "./api/a.ts";\napp.get("/api/orders", list);\nconst x = 1;\n';
  const run = (tool: string, file_path: string, input: Record<string, unknown>, content: string | null = before) =>
    classify({ tool, input: { file_path, ...input } }, { ...ctx, readFile: () => content });
  const added = 'app.post("/api/keys", key);';

  test("a route added, changed or removed is public_api", () => {
    assert.equal(run("Write", "src/app.ts", { content: `${before}${added}\n` }), "public_api");
    assert.equal(run("Write", "src/app.ts", { content: "const x = 1;\n" }), "public_api");
    assert.equal(run("Write", "server.py", { content: "@app.get('/api/a')" }, null), "public_api");
    assert.equal(run("Edit", "src/app.ts", { old_string: "orders", new_string: "users" }), "public_api");
    assert.equal(run("Edit", "src/app.ts", { old_string: "a", new_string: added }, null), "public_api");
  });

  test("same routes, a test, not code or a file outside the project is not a decision", () => {
    assert.equal(run("Edit", "src/app.ts", { old_string: "x = 1", new_string: "x = 2" }), null);
    assert.equal(run("Write", "src/app.ts", { content: before.replace("./api/a.ts", "./api/b.ts") }), null);
    for (const path of ["src/app.test.ts", "e2e/orders.ts", "docs/api.md", "/tmp/app.ts"]) {
      assert.equal(run("Write", path, { content: added }, null), null, path);
    }
  });
});

describe("a temporary schema created by this same command (deputy-2l5.66)", () => {
  const psql = (sql: string) => `psql "$DATABASE_URL" -qc '${sql}'`;
  const both = (name: string) => `${psql(`create schema ${name}`)}; ${psql(`drop schema ${name} cascade`)}`;

  expect("dropping your own temporary one is not a decision", null, [
    `S=smoke_$$; psql -q "$DATABASE_URL" -c "create schema $S"; export PGOPTIONS="-c search_path=$S"
node migrate.ts
psql -q "$DATABASE_URL" -c "drop schema $S cascade" 2>&1 | head -1`,
    `psql "$DATABASE_URL" -qc 'create schema smoke'; export PGOPTIONS='-c search_path=smoke'
kill $P; psql "$DATABASE_URL" -qc 'drop schema smoke cascade' 2>&1 | tail -1`,
    both("e2e_check"), both("orders_scratch_check"), both("killcheck"), both("tmp1"), both("smoke2_run"),
    `(${psql("create schema tmp")}); ${psql("drop schema if exists tmp")}`,
    `echo "create schema smoke" | psql; echo "drop schema smoke" | psql`,
    "psql <<'EOF'\ncreate schema smoke_a; create schema smoke_b;\ndrop schema smoke_a, smoke_b cascade;\nEOF",
    'export S=tmp_1; psql -c "create schema ${S}"; psql -c "drop schema $S"',
    `psql -h db -d app -c "create schema smoke"; psql --host=db --dbname app -qtAc "drop schema smoke"`,
    `${psql("create schema smoke")}; psql "$PROD" -c "select 1"; ${psql("drop schema smoke")}`,
  ]);

  expect("any other schema drop is irreversible", "irreversible", [
    psql("drop schema smoke cascade"),
    `${psql("drop schema smoke")}; ${psql("create schema smoke")}`,
    `${psql("create schema smoke")}; ${psql("drop schema smoke_2")}`,
    `${psql("create schema if not exists smoke")}; ${psql("drop schema smoke")}`,
    both("reports"), both("public"), both("manual"),
    both("checkout"), both("templates"), both("temporal"), both("healthcheck"), both("skillcheck"),
    `${psql("create schema smoke")}; export PGHOST=prod; ${psql("drop schema smoke")}`,
    `${psql("create schema smoke")}; source prod.env; ${psql("drop schema smoke")}`,
    'mysql -e "create schema smoke"; mysql -e "drop schema smoke"',
    'S=smoke_$$; psql -c "create schema $S"; S=public; psql -c "drop schema $S"',
    'S=reports; psql -c "create schema $S"; psql -c "drop schema $S"',
    'S=$(date)_tmp; psql -c "create schema $S"; psql -c "drop schema $S"',
    'S=$tmp; psql -c "create schema $S"; psql -c "drop schema $S"',
    'S=smoke; read S; psql -c "create schema $S"; psql -c "drop schema $S"',
    'for S in smoke; do psql -c "create schema $S"; psql -c "drop schema $S"; done',
    'S=smoke psql -c "create schema $S"; psql -c "drop schema $S"',
    'psql -c "create schema $tmp"; psql -c "drop schema $tmp"',
    `${psql("create schema smoke")}; ${psql("drop schema smoke, public")}`,
    `${psql("create schema smoke")}; ${psql('drop schema smoke, "public"')}`,
    `${psql("create schema smoke")}; ${psql("drop schema smoke cascade; drop table orders")}`,
    `echo "create schema smoke"; ${psql("drop schema smoke")}`,
    `echo "create schema smoke" | psql -c "drop schema smoke"`,
    `${psql("create schema smoke")}; echo "drop schema public" | psql`,
    'psql "$DEV" -c "create schema smoke"; psql "$PROD" -c "drop schema smoke"',
    ...["-h prod", "--host=prod", "-p 6432", "-U admin", "-d prod", "--dbname prod", "prod"].map(
      (other) => `psql -c "create schema smoke"; psql ${other} -c "drop schema smoke"`),
  ]);
});
