import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const script = fileURLToPath(new URL("./provision.sh", import.meta.url));
const secrets = { FLY_API_TOKEN: "fo1_secret-token", ANTHROPIC_API_KEY: "sk-ant-secret" };
const dirs: string[] = [];
after(() => Promise.all(dirs.map((dir) => rm(dir, { recursive: true }))));

// Подставной fly: помнит состояние организации и пишет каждый вызов, который что-то меняет.
const fakeFly = `#!/usr/bin/env node
const fs = require("node:fs");
const file = process.env.FAKE_STATE;
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
const line = args.join(" ");
if (process.env.FAIL_ON && line.startsWith(process.env.FAIL_ON)) { console.error("отказ: " + line); process.exit(1); }
const after = (flag) => args[args.indexOf(flag) + 1];
const change = () => state.changes.push(line);
const [, group, verb] = args;
if (args[0] === "version") console.log("fly v0.5.34 linux/amd64");
else if (group === "list") console.log(Object.keys(state.sprites).join("\\n"));
else if (group === "create") { change(); state.sprites[args[4]] = { labels: [after("--label")], services: {}, url: process.env.FAKE_URL ?? "https://" + args[4] + "-abc12.sprites.app" }; }
else if (group === "api") {
  const [kind, ...rest] = args[4].split("/").slice(2);
  const found = kind === "sprites" ? state.sprites[rest[0]] : state.grants[rest.join("/")];
  if (!found) process.exit(22);
  console.log(JSON.stringify(found));
} else if (group === "spend-limit") { change(); state.sprites[args[5]].spend_limit = { amount_cents: args[6] * 100 }; }
else if (group === "grants") { change(); state.grants[after("--service") + "/" + args[5]] = {}; }
else if (group === "exec") {
  const name = after("-s");
  const command = args[args.indexOf("-lc") + 1];
  if (command.includes('cat "$1/.provision-sum"')) process.stdout.write(state.sums[name] ?? "");
  else { change(); if (command.includes('tee "$1/.provision-sum"')) state.sums[name] = args.at(-1); }
} else if (group === "file") { change(); fs.copyFileSync(args.at(-2), process.env.FAKE_STATE + "." + after("-s") + ".tgz"); }
else if (group === "services") {
  change();
  if (verb === "register") state.sprites[args[5]].services[args[6]] = { description: after("--description"), exposure: "authenticated" };
} else if (group === "config") {
  change();
  if (args.includes("--url-auth")) state.sprites[args[5]].services.http.exposure = "public";
  if (args.includes("--private-service")) state.sprites[args[5]].services[after("--private-service")].exposure = "authenticated";
} else { console.error("подставной fly не знает: " + line); process.exit(2); }
fs.writeFileSync(file, JSON.stringify(state));
`;

type Sprite = { services: Record<string, { exposure: string }> };
type State = { sprites: Record<string, Sprite>; grants: Record<string, unknown>; changes: string[] };

async function stand(provision = script) {
  const dir = await mkdtemp(join(tmpdir(), "provision-"));
  dirs.push(dir);
  const file = join(dir, "state.json");
  await writeFile(join(dir, "fly"), fakeFly);
  await chmod(join(dir, "fly"), 0o755);
  await writeFile(file, JSON.stringify({ sprites: {}, grants: {}, sums: {}, changes: [] }));

  const run = async (env: Record<string, string> = {}) => {
    const full = {
      PATH: `${dir}${delimiter}${process.env.PATH}`,
      FAKE_STATE: file,
      FLY_ORG: "test-org",
      CLAUDE_CONNECTION_ID: "conn_123",
      ...secrets,
      ...env,
    };
    const result = await promisify(execFile)("bash", [provision], { env: full }).then(
      ({ stdout, stderr }) => ({ code: 0, output: stdout + stderr }),
      (error: { code: number; stdout: string; stderr: string }) => ({ code: error.code, output: error.stdout + error.stderr }),
    );
    const state = JSON.parse(await readFile(file, "utf8")) as State;
    await writeFile(file, JSON.stringify({ ...state, changes: [] }));
    return { ...result, state };
  };
  // Кто-то открыл адрес сервиса мимо скрипта.
  const expose = async (sprite: string, service: string) => {
    const state = JSON.parse(await readFile(file, "utf8")) as State;
    state.sprites[sprite]!.services[service]!.exposure = "public";
    await writeFile(file, JSON.stringify(state));
  };
  // Что лежало в последнем архиве, отправленном на Sprite.
  const pushed = async (sprite: string) =>
    (await promisify(execFile)("tar", ["-tzf", `${file}.${sprite}.tgz`])).stdout.split("\n");
  return Object.assign(run, { expose, pushed });
}

const count = (changes: string[], start: string) => changes.filter((line) => line.startsWith(start)).length;

test("первый запуск создаёт весь стенд, второй ничего не меняет", async () => {
  const run = await stand();
  const first = await run();
  assert.equal(first.code, 0, first.output);
  const { changes, grants, sprites } = first.state;
  assert.deepEqual(Object.keys(sprites).sort(), ["deputy", "work"]);
  assert.deepEqual(Object.keys(grants).sort(), [
    "runner/deputy-work-runner",
    "sprite.checkpoint/deputy-work-checkpoint",
    "sprite.destroy/deputy-work-destroy",
    "sprite.fork/deputy-work-fork",
    "sprite.start/deputy-work-start",
  ]);
  assert.equal(count(changes, "sprites spend-limit set"), 2);
  assert.equal(count(changes, "sprites services register"), 3);
  assert.deepEqual(
    changes.filter((line) => line.startsWith("sprites config update")),
    ["sprites config update -o test-org deputy --url-auth public"],
  );
  const runner = changes.find((line) => line.includes("register -o test-org work runner"));
  const web = changes.find((line) => line.includes("register -o test-org deputy http"));
  for (const line of [runner, web]) {
    assert.match(line ?? "", /ANTHROPIC_BASE_URL=http:\/\/sprite\.internal\/v1\/gateway\/anthropic\/conn_123 /);
  }
  assert.match(runner ?? "", /\/opt\/deputy\/src\/runner\/server\.ts$/);

  const second = await run();
  assert.equal(second.code, 0, second.output);
  // Остаётся только проверка окружения внутри каждого Sprite: она сама смотрит, что уже стоит.
  assert.deepEqual(
    second.state.changes.filter((line) => !line.includes("useradd")),
    [],
  );
  assert.match(second.output, /Sprite work: есть[\s\S]*грант deputy-work-runner: есть[\s\S]*сервис admin на deputy: есть/);
});

test("заданный CLAUDE_PROVIDER попадает в адрес шлюза обоих сервисов", async () => {
  const run = await stand();
  const { changes } = (await run({ CLAUDE_PROVIDER: "other" })).state;
  for (const service of ["work runner", "deputy http"]) {
    const line = changes.find((change) => change.includes(`register -o test-org ${service}`));
    assert.match(line ?? "", /\/v1\/gateway\/other\/conn_123 /);
  }
});

test("окружение ставится на оба Sprite, sudo у пользователя — только на work", async () => {
  const run = await stand();
  const { changes } = (await run()).state;
  const runtime = changes.filter((line) => line.startsWith("sprites exec") && line.includes("useradd"));
  assert.equal(runtime.length, 2);
  assert.match(runtime[0] ?? "", /^sprites exec -o test-org -s work [\s\S]* provision deputyd sudo$/);
  assert.match(runtime[1] ?? "", /^sprites exec -o test-org -s deputy [\s\S]* provision deputyd no$/);
});

for (const [updated, passes] of [["2.1.350", true], ["2.1.300", false]] as const) {
  test(`claude update кладёт ${updated} в ~/.local/bin, которого не было в PATH`, async () => {
    const { changes } = (await (await stand())()).state;
    const sent = changes.find((line) => line.startsWith("sprites exec") && line.includes("claude update")) ?? "";
    // Проверка версии ровно в том виде, в каком ушла на Sprite; остальное требует sudo и /usr/bin/node.
    const check = /claude_version\(\) \{[\s\S]*echo "Claude Code \$\(claude_version\)"/.exec(sent)?.[0];
    assert.ok(check, sent);

    const home = await mkdtemp(join(tmpdir(), "provision-home-"));
    dirs.push(home);
    await mkdir(join(home, "image"));
    await writeFile(
      join(home, "image", "claude"),
      `#!/bin/sh
if [ "$1" != update ]; then echo "2.1.286 (Claude Code)"; exit; fi
mkdir -p "$HOME/.local/bin"
printf '#!/bin/sh\\necho "${updated} (Claude Code)"\\n' > "$HOME/.local/bin/claude"
chmod +x "$HOME/.local/bin/claude"
`,
      { mode: 0o755 },
    );
    const env = { HOME: home, PATH: [join(home, "image"), "/usr/bin", "/bin"].join(delimiter) };
    const run = promisify(execFile)("bash", ["-c", `set -euo pipefail; ${check}`], { env });
    if (passes) assert.match((await run).stdout, new RegExp(`Claude Code ${updated}`));
    else await assert.rejects(run, /Claude Code ниже 2\.1\.349/);
  });
}

test("на work заводится git-репо проекта от deputyd, runner получает его путь", async () => {
  const run = await stand();
  const { changes } = (await run()).state;
  const init = 'if [ "$2" = sudo ]; then sudo -H -u "$1" git init -q "/home/$1/project"; fi';
  // Репо есть до того, как поднимется runner.
  const runtime = changes.findIndex((line) => line.includes("-s work") && line.includes(init));
  const registered = changes.findIndex((line) => line.includes("register -o test-org work runner"));
  assert.ok(runtime >= 0 && runtime < registered);
  assert.match(changes[registered] ?? "", / DEPUTY_PROJECT_DIR=\/home\/deputyd\/project \/usr\/bin\/node /);
  const web = changes.find((line) => line.includes("register -o test-org deputy http"));
  assert.doesNotMatch(web ?? "", /DEPUTY_PROJECT_DIR/);
});

test("deputy получает шаблон адреса приложения из url work", async () => {
  const { changes } = (await (await stand())()).state;
  const web = changes.find((line) => line.includes("register -o test-org deputy http"));
  assert.match(web ?? "", / DEPUTY_APP_URL=https:\/\/\{sprite\}-abc12\.sprites\.app \/usr\/bin\/node /);
  const runner = changes.find((line) => line.includes("register -o test-org work runner"));
  assert.doesNotMatch(runner ?? "", /DEPUTY_APP_URL/);
});

for (const url of ["", "https://other-abc12.sprites.app"]) {
  test(`адрес work «${url}»: предупреждение, переменной нет, стенд собирается`, async () => {
    const result = await (await stand())({ FAKE_URL: url });
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /DEPUTY_APP_URL не задаю/);
    const web = result.state.changes.find((line) => line.includes("register -o test-org deputy http"));
    assert.ok(web);
    assert.doesNotMatch(web, /DEPUTY_APP_URL/);
  });
}

test("открытый адрес runner и admin закрывается повторным запуском", async () => {
  const run = await stand();
  await run();
  await run.expose("work", "runner");
  await run.expose("deputy", "admin");
  const result = await run();
  assert.equal(result.code, 0, result.output);
  assert.deepEqual(
    result.state.changes.filter((line) => line.startsWith("sprites config update")),
    [
      "sprites config update -o test-org work --private-service runner",
      "sprites config update -o test-org deputy --private-service admin",
    ],
  );
});

test("сбой шага останавливает скрипт, повторный запуск доделывает", async () => {
  const run = await stand();
  const failed = await run({ FAIL_ON: "sprites grants create" });
  assert.notEqual(failed.code, 0);
  assert.equal(count(failed.state.changes, "sprites exec"), 0);
  assert.equal(count(failed.state.changes, "sprites services"), 0);

  const resumed = await run();
  assert.equal(resumed.code, 0, resumed.output);
  assert.equal(count(resumed.state.changes, "sprites create"), 0);
  assert.equal(count(resumed.state.changes, "sprites grants create"), 5);
});

test("код, не доехавший до перезапуска сервиса, копируется снова", async () => {
  const run = await stand();
  const failed = await run({ FAIL_ON: "sprites services restart" });
  assert.notEqual(failed.code, 0);
  const resumed = await run();
  assert.equal(count(resumed.state.changes, "sprites file push -o test-org -s work"), 1);
  assert.equal(count(resumed.state.changes, "sprites services restart -o test-org work runner"), 1);
});

for (const name of ["results.json", "translations.json"]) {
  test(`${name} из корня едет вместе с кодом и меняет контрольную сумму`, async () => {
    // Свой корень репо: настоящий трогать нельзя.
    const root = await mkdtemp(join(tmpdir(), "provision-root-"));
    dirs.push(root);
    await mkdir(join(root, "tools"));
    await mkdir(join(root, "src"));
    await copyFile(script, join(root, "tools", "provision.sh"));
    for (const name of ["package.json", "package-lock.json", "src/a.ts"]) await writeFile(join(root, name), "{}");
    const run = await stand(join(root, "tools", "provision.sh"));

    const bare = await run();
    assert.equal(bare.code, 0, bare.output);
    assert.ok(!(await run.pushed("deputy")).includes(name));

    await writeFile(join(root, name), '{"runs":[]}');
    const added = await run();
    assert.equal(added.code, 0, added.output);
    assert.equal(count(added.state.changes, "sprites file push -o test-org -s deputy"), 1);
    assert.ok((await run.pushed("deputy")).includes(name));
    // Старый файл на Sprite убирается до распаковки.
    const unpack = added.state.changes.find((line) => line.includes("-s deputy") && line.includes("tar --no-same-owner")) ?? "";
    assert.match(unpack, new RegExp(`rm -rf [^\\n]*"\\$1/${name}"[\\s\\S]*tar --no-same-owner`));

    const repeated = await run();
    assert.equal(count(repeated.state.changes, "sprites file push"), 0);

    await writeFile(join(root, name), '{"runs":[1]}');
    assert.equal(count((await run()).state.changes, "sprites file push -o test-org -s deputy"), 1);

    // Файла в корне больше нет: копия на Sprite удаляется и новая не едет.
    await rm(join(root, name));
    const removed = await run();
    assert.equal(removed.code, 0, removed.output);
    assert.ok(!(await run.pushed("deputy")).includes(name));
    const cleanup = removed.state.changes.find((line) => line.includes("-s deputy") && line.includes("tar --no-same-owner")) ?? "";
    assert.ok(cleanup.includes(`"$1/${name}"`), cleanup);
  });
}

test("ключи из окружения не попадают ни в вывод, ни в вызовы fly", async () => {
  const run = await stand();
  const { output, state } = await run();
  for (const secret of Object.values(secrets)) {
    assert.ok(!output.includes(secret));
    assert.ok(!state.changes.join("\n").includes(secret));
  }
});

test("ключ вместо connection_id отвергается до первого вызова и не печатается", async () => {
  const run = await stand();
  const result = await run({ CLAUDE_CONNECTION_ID: secrets.ANTHROPIC_API_KEY });
  assert.notEqual(result.code, 0);
  assert.ok(!result.output.includes(secrets.ANTHROPIC_API_KEY));
  assert.deepEqual(result.state.changes, []);
});
