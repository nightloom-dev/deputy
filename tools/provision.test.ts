import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const script = fileURLToPath(new URL("./provision.sh", import.meta.url));
const secrets = { FLY_API_TOKEN: "fo1_secret-token", ANTHROPIC_API_KEY: "sk-ant-secret" };
const dirs: string[] = [];
after(() => Promise.all(dirs.map((dir) => rm(dir, { recursive: true }))));

// A fake fly: remembers the organization state and writes every call that changes something.
const fakeFly = `#!/usr/bin/env node
const fs = require("node:fs");
const file = process.env.FAKE_STATE;
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
const line = args.join(" ");
if (process.env.FAIL_ON && line.startsWith(process.env.FAIL_ON)) { console.error("refused: " + line); process.exit(1); }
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
} else { console.error("the fake fly does not know: " + line); process.exit(2); }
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
  // Someone opened the service address bypassing the script.
  const expose = async (sprite: string, service: string) => {
    const state = JSON.parse(await readFile(file, "utf8")) as State;
    state.sprites[sprite]!.services[service]!.exposure = "public";
    await writeFile(file, JSON.stringify(state));
  };
  // What was in the last archive sent to the Sprite.
  const pushed = async (sprite: string) =>
    (await promisify(execFile)("tar", ["-tzf", `${file}.${sprite}.tgz`])).stdout.split("\n");
  return Object.assign(run, { expose, pushed });
}

const count = (changes: string[], start: string) => changes.filter((line) => line.startsWith(start)).length;

test("the first run creates the whole stand, the second changes nothing", async () => {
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
  // Kyiv time on pages only on deputy.
  assert.match(web ?? "", / TZ=Europe\/Kyiv /);
  assert.doesNotMatch(runner ?? "", /TZ=/);

  const second = await run();
  assert.equal(second.code, 0, second.output);
  // Only the environment check inside each Sprite remains: it looks at what is already installed.
  assert.deepEqual(
    second.state.changes.filter((line) => !line.includes("useradd")),
    [],
  );
  assert.match(second.output, /Sprite work: exists[\s\S]*grant deputy-work-runner: exists[\s\S]*service admin on deputy: already registered/);
});

test("the given CLAUDE_PROVIDER gets into the gateway address of both services", async () => {
  const run = await stand();
  const { changes } = (await run({ CLAUDE_PROVIDER: "other" })).state;
  for (const service of ["work runner", "deputy http"]) {
    const line = changes.find((change) => change.includes(`register -o test-org ${service}`));
    assert.match(line ?? "", /\/v1\/gateway\/other\/conn_123 /);
  }
});

test("DEPUTY_VIDEO_URL goes only to http on deputy, without it the link is removed", async () => {
  const run = await stand();
  const url = "https://video.example/watch?v=1&t=2";
  const set = (await run({ DEPUTY_VIDEO_URL: url })).state.changes.filter((line) => line.includes("services register"));
  const withVideo = set.filter((line) => line.includes("DEPUTY_VIDEO_URL"));
  assert.equal(withVideo.length, 1);
  assert.match(withVideo[0]!, /register -o test-org deputy http /);
  assert.ok(withVideo[0]!.includes(` DEPUTY_VIDEO_URL=${url} `), withVideo[0]);

  const unset = (await run()).state.changes.filter((line) => line.includes("services register"));
  assert.equal(unset.length, 1);
  assert.match(unset[0]!, /register -o test-org deputy http /);
  assert.doesNotMatch(unset[0]!, /DEPUTY_VIDEO_URL/);
});

test("a DEPUTY_VIDEO_URL without https:// or with a space is rejected before the first fly call", async () => {
  const run = await stand();
  for (const url of ["http://video.example/1", "video.example", "https://", "https://video.example/a b"]) {
    const result = await run({ DEPUTY_VIDEO_URL: url });
    assert.notEqual(result.code, 0, url);
    assert.match(result.output, /DEPUTY_VIDEO_URL must be an https:\/\/ URL without spaces/);
    assert.deepEqual(result.state.changes, []);
  }
});

test("the environment is set on both Sprites, user sudo only on work", async () => {
  const run = await stand();
  const { changes } = (await run()).state;
  const runtime = changes.filter((line) => line.startsWith("sprites exec") && line.includes("useradd"));
  assert.equal(runtime.length, 2);
  assert.match(runtime[0] ?? "", /^sprites exec -o test-org -s work [\s\S]* provision deputyd sudo$/);
  assert.match(runtime[1] ?? "", /^sprites exec -o test-org -s deputy [\s\S]* provision deputyd no$/);
});

for (const [updated, passes] of [["2.1.350", true], ["2.1.300", false]] as const) {
  test(`claude update puts ${updated} into ~/.local/bin, which was not in PATH`, async () => {
    const { changes } = (await (await stand())()).state;
    const sent = changes.find((line) => line.startsWith("sprites exec") && line.includes("claude update")) ?? "";
    // The version check exactly as it went to the Sprite; the rest needs sudo and /usr/bin/node.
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
    else await assert.rejects(run, /Claude Code is older than 2\.1\.349/);
  });
}

// Fake Postgres commands: what is installed, who is in the database and what was changed are files in one folder.
const fakePostgres = {
  sudo: 'if [ "$1" = -u ]; then export AS="$2"; shift 2; fi\nexec "$@"',
  "apt-get": 'echo "apt-get $*" >>"$PG/changes"\nif [ "$1" = install ]; then cp "$PG/pg_ctlcluster" "$PG/bin/"; fi',
  sleep: 'echo >>"$PG/sleeps"',
  pg_isready: '[ ! -e "$PG/down" ]',
  createuser: 'echo "$AS: createuser $*" >>"$PG/changes"\necho "${@: -1}" >>"$PG/roles"',
  createdb: 'echo "$AS: createdb $*" >>"$PG/changes"\necho "${@: -1}" >>"$PG/bases"',
  psql: `case "$*" in
  *pg_roles*) cat "$PG/roles" ;;
  *pg_database*) cat "$PG/bases" ;;
  *server_version*) echo 18.1 ;;
  "-d demo -c select 1") [ "$AS" = deputyd ] && grep -Fxq deputyd "$PG/roles" && grep -Fxq demo "$PG/bases" && [ ! -e "$PG/denied" ] ;;
  *) exit 2 ;;
esac`,
};

// The Postgres step exactly as it went to work, on fake commands.
async function postgres() {
  const { changes } = (await (await stand())()).state;
  const sent = changes.find((line) => line.startsWith("sprites exec") && line.includes("-s work") && line.includes("useradd")) ?? "";
  const step = /if \[ "\$2" = sudo \]; then\n *cd \/[\s\S]*?echo "Postgres \$version"\n *fi/.exec(sent)?.[0];
  assert.ok(step, sent);

  const dir = await mkdtemp(join(tmpdir(), "provision-pg-"));
  dirs.push(dir);
  await mkdir(join(dir, "bin"));
  for (const [name, body] of Object.entries(fakePostgres)) {
    await writeFile(join(dir, "bin", name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  }
  await writeFile(join(dir, "pg_ctlcluster"), "#!/bin/sh\n", { mode: 0o755 });
  for (const file of ["roles", "bases", "changes", "sleeps"]) await writeFile(join(dir, file), "");
  // The real pg_ctlcluster and psql of this machine must not get into PATH.
  for (const tool of ["bash", "cat", "cp", "grep", "seq"]) await symlink(`/usr/bin/${tool}`, join(dir, "bin", tool));

  const run = (sudoer = "sudo") =>
    promisify(execFile)("bash", ["-c", `set -euo pipefail; ${step}`, "provision", "deputyd", sudoer], {
      env: { PATH: join(dir, "bin"), PG: dir },
    });
  const lines = async (file: string) => (await readFile(join(dir, file), "utf8")).split("\n").filter(Boolean);
  const touch = (file: string) => writeFile(join(dir, file), "");
  const installed = () => copyFile(join(dir, "pg_ctlcluster"), join(dir, "bin", "pg_ctlcluster"));
  return { run, lines, touch, installed, sleeps: async () => (await readFile(join(dir, "sleeps"), "utf8")).length };
}

test("Postgres, the deputyd role and the demo database are created once", async () => {
  const pg = await postgres();
  assert.match((await pg.run()).stdout, /^Postgres 18\.1$/m);
  const made = [
    "apt-get update",
    "apt-get install -y postgresql",
    "postgres: createuser --createdb deputyd",
    "postgres: createdb --owner deputyd demo",
  ];
  assert.deepEqual(await pg.lines("changes"), made);
  await pg.run();
  assert.deepEqual(await pg.lines("changes"), made);
});

test("a manually installed Postgres is not reinstalled", async () => {
  const pg = await postgres();
  await pg.installed();
  await pg.run();
  assert.equal(count(await pg.lines("changes"), "apt-get"), 0);
});

test("Postgres is not installed on deputy", async () => {
  const pg = await postgres();
  await pg.run("no");
  assert.deepEqual(await pg.lines("changes"), []);
});

test("Postgres does not respond for 30 seconds: a clear error, nothing is written to the database", async () => {
  const pg = await postgres();
  await pg.installed();
  await pg.touch("down");
  await assert.rejects(pg.run(), /Postgres did not respond in 30 s/);
  assert.equal(await pg.sleeps(), 30);
  assert.deepEqual(await pg.lines("changes"), []);
});

test("deputyd did not connect to demo: the step fails", async () => {
  const pg = await postgres();
  await pg.touch("denied");
  await assert.rejects(pg.run(), (error: { stdout: string }) => !error.stdout.includes("Postgres 18.1"));
});

test("on work a git repo of the project is created by deputyd, runner gets its path", async () => {
  const run = await stand();
  const { changes } = (await run()).state;
  const init = 'if [ "$2" = sudo ]; then sudo -H -u "$1" git init -q "/home/$1/project"; fi';
  // The repo exists before runner starts.
  const runtime = changes.findIndex((line) => line.includes("-s work") && line.includes(init));
  const registered = changes.findIndex((line) => line.includes("register -o test-org work runner"));
  assert.ok(runtime >= 0 && runtime < registered);
  assert.match(changes[registered] ?? "", / DEPUTY_PROJECT_DIR=\/home\/deputyd\/project \/usr\/bin\/node /);
  const web = changes.find((line) => line.includes("register -o test-org deputy http"));
  assert.doesNotMatch(web ?? "", /DEPUTY_PROJECT_DIR/);
});

test("deputy gets the app address template from the url of work", async () => {
  const { changes } = (await (await stand())()).state;
  const web = changes.find((line) => line.includes("register -o test-org deputy http"));
  assert.match(web ?? "", / DEPUTY_APP_URL=https:\/\/\{sprite\}-abc12\.sprites\.app \/usr\/bin\/node /);
  const runner = changes.find((line) => line.includes("register -o test-org work runner"));
  assert.doesNotMatch(runner ?? "", /DEPUTY_APP_URL/);
});

for (const url of ["", "https://other-abc12.sprites.app"]) {
  test(`work address “${url}”: a warning, no variable, the stand is built`, async () => {
    const result = await (await stand())({ FAKE_URL: url });
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /not setting DEPUTY_APP_URL/);
    const web = result.state.changes.find((line) => line.includes("register -o test-org deputy http"));
    assert.ok(web);
    assert.doesNotMatch(web, /DEPUTY_APP_URL/);
  });
}

test("an open address of runner and admin is closed by a repeated run", async () => {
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

test("a failed step stops the script, a repeated run finishes it", async () => {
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

test("code that did not reach the service restart is copied again", async () => {
  const run = await stand();
  const failed = await run({ FAIL_ON: "sprites services restart" });
  assert.notEqual(failed.code, 0);
  const resumed = await run();
  assert.equal(count(resumed.state.changes, "sprites file push -o test-org -s work"), 1);
  assert.equal(count(resumed.state.changes, "sprites services restart -o test-org work runner"), 1);
});

for (const name of ["results.json", "translations.json"]) {
  test(`${name} from the root ships with the code and changes the checksum`, async () => {
    // Its own repo root: the real one must not be touched.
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
    // The old file on the Sprite is removed before unpacking.
    const unpack = added.state.changes.find((line) => line.includes("-s deputy") && line.includes("tar --no-same-owner")) ?? "";
    assert.match(unpack, new RegExp(`rm -rf [^\\n]*"\\$1/${name}"[\\s\\S]*tar --no-same-owner`));

    const repeated = await run();
    assert.equal(count(repeated.state.changes, "sprites file push"), 0);

    await writeFile(join(root, name), '{"runs":[1]}');
    assert.equal(count((await run()).state.changes, "sprites file push -o test-org -s deputy"), 1);

    // The file is no longer in the root: the copy on the Sprite is removed and a new one is not sent.
    await rm(join(root, name));
    const removed = await run();
    assert.equal(removed.code, 0, removed.output);
    assert.ok(!(await run.pushed("deputy")).includes(name));
    const cleanup = removed.state.changes.find((line) => line.includes("-s deputy") && line.includes("tar --no-same-owner")) ?? "";
    assert.ok(cleanup.includes(`"$1/${name}"`), cleanup);
  });
}

test("keys from the environment get neither into the output nor into fly calls", async () => {
  const run = await stand();
  const { output, state } = await run();
  for (const secret of Object.values(secrets)) {
    assert.ok(!output.includes(secret));
    assert.ok(!state.changes.join("\n").includes(secret));
  }
});

test("a key instead of connection_id is rejected before the first call and is not printed", async () => {
  const run = await stand();
  const result = await run({ CLAUDE_CONNECTION_ID: secrets.ANTHROPIC_API_KEY });
  assert.notEqual(result.code, 0);
  assert.ok(!result.output.includes(secrets.ANTHROPIC_API_KEY));
  assert.deepEqual(result.state.changes, []);
});
