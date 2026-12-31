// AC-20, the drift part: a real git repository in a temp folder, edits made by real commands.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { makeDrift, routeLines, withoutImports } from "./drift.ts";

const rules = { apiPaths: ["src/api/"], schemaPaths: ["migrations"], projectType: "hackathon" };

const FILES: Record<string, string> = {
  "package.json": '{\n  "name": "demo",\n  "dependencies": { "zod": "4" }\n}\n',
  "Cargo.toml": '[package]\nname = "demo"\n\n[dependencies]\nserde = "1"\n',
  "docker-compose.yml": "services:\n  db:\n    image: postgres:16\n",
  "migrations/001.sql": "create table users (id int);\n",
  "src/api/users.ts": "export const users = 1;\n",
  "src/app.ts": "export const app = 1;\n",
  ".gitignore": "node_modules\ndist\n",
};

function repo(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "drift-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const sh = (script: string) =>
    execFileSync("sh", ["-ec", script], {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
        GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
      },
    });
  for (const [path, text] of Object.entries(FILES)) {
    sh(`mkdir -p "$(dirname '${path}')"\ncat > '${path}' <<'END'\n${text}END`);
  }
  sh("git init -q\ngit add -A\ngit commit -qm init");
  return { cwd, sh, drift: makeDrift(cwd, rules) };
}

test("AC-20: an untouched tree and an edit outside the table are not a change", (t) => {
  const { sh, drift } = repo(t);
  assert.deepEqual(drift.changed(), []);
  sh("sed -i 's/1/2/' src/app.ts && echo new > src/new.ts");
  sh("mkdir -p node_modules/x dist && echo '{\"dependencies\":{\"a\":\"1\"}}' > node_modules/x/package.json && echo a > dist/a.js");
  assert.deepEqual(drift.changed(), []);
});

test("AC-20: sed on files from the table is seen, restoring clears the finding", (t) => {
  const { sh, drift } = repo(t);
  sh("sed -i 's/int/bigint/' migrations/001.sql && sed -i 's/1/2/' src/api/users.ts && sed -i 's/16/17/' docker-compose.yml");
  assert.deepEqual(drift.changed(), ["docker-compose.yml", "migrations/001.sql", "src/api/users.ts"]);
  sh("git checkout -q -- .");
  assert.deepEqual(drift.changed(), []);
});

test("AC-20: only the dependency sections of manifests matter", (t) => {
  const { sh, drift } = repo(t);
  sh(`sed -i 's/"demo"/"other"/' package.json && sed -i 's/name = "demo"/name = "other"/' Cargo.toml`);
  sh(`mkdir sub && echo '{"type":"module"}' > sub/package.json`);
  assert.deepEqual(drift.changed(), []);
  sh(`sed -i 's/"zod": "4"/"zod": "4", "ioredis": "5"/' package.json && sed -i 's/serde = "1"/serde = "2"/' Cargo.toml`);
  sh(`echo '{"devDependencies":{"a":"1"}}' > sub/package.json`);
  assert.deepEqual(drift.changed(), ["Cargo.toml", "package.json", "sub/package.json"]);
});

test("AC-20: a script deleting any file in git, also outside the table", (t) => {
  const { sh, drift } = repo(t);
  sh("printf 'rm src/app.ts Cargo.toml\\n' > cleanup.sh && sh cleanup.sh");
  assert.deepEqual(drift.changed(), ["Cargo.toml", "src/app.ts"]);
});

test("AC-20: a new migration and a new compose", (t) => {
  const { sh, drift } = repo(t);
  sh("echo 'drop table users;' > migrations/002.sql && echo 'services: {}' > compose.yaml");
  assert.deepEqual(drift.changed(), ["compose.yaml", "migrations/002.sql"]);
});

test("AC-20: a commit by Claude itself hides nothing", (t) => {
  const { sh, drift } = repo(t);
  sh("echo 'drop table users;' > migrations/002.sql && git rm -q src/app.ts && git add -A && git commit -qm sneaky");
  assert.deepEqual(drift.changed(), ["migrations/002.sql", "src/app.ts"]);
});

test("AC-20: a new file outside the table in git is not a change, deleting it later is", (t) => {
  const { sh, drift } = repo(t);
  sh("echo new > src/new.ts && git add -A");
  assert.deepEqual(drift.changed(), []);
  sh("git commit -qm feature");
  assert.deepEqual(drift.changed(), []);
  sh("git rm -q src/new.ts && git commit -qm cleanup");
  assert.deepEqual(drift.changed(), ["src/new.ts"]);
});

test("AC-20: accept() without paths accepts a neighbouring decision but not what was found", (t) => {
  const { sh, drift } = repo(t);
  sh("sed -i 's/int/bigint/' migrations/001.sql");
  assert.deepEqual(drift.changed(), ["migrations/001.sql"]);
  sh("sed -i 's/bigint/text/' migrations/001.sql && sed -i 's/1/2/' src/api/users.ts");
  drift.accept();
  assert.deepEqual(drift.changed(), ["migrations/001.sql"]);
});

test("AC-20: after the file is restored accept() accepts an allowed edit again", (t) => {
  const { sh, drift } = repo(t);
  sh("sed -i 's/int/bigint/' migrations/001.sql");
  drift.changed();
  sh("git checkout -q -- .");
  drift.changed();
  sh("sed -i 's/int/text/' migrations/001.sql");
  drift.accept();
  assert.deepEqual(drift.changed(), []);
});

test("AC-20: accept(paths) accepts what is named: a file, a folder, an absolute path, a deletion", (t) => {
  const { cwd, sh, drift } = repo(t);
  sh("sed -i 's/int/bigint/' migrations/001.sql && echo x > migrations/002.sql && sed -i 's/1/2/' src/api/users.ts");
  sh("rm src/app.ts docker-compose.yml");
  drift.changed();
  drift.accept(["migrations", join(cwd, "src/app.ts")]);
  assert.deepEqual(drift.changed(), ["docker-compose.yml", "src/api/users.ts"]);
  drift.accept(["docker-compose.yml", "src/api/users.ts"]);
  assert.deepEqual(drift.changed(), []);
});

test("AC-20: .gitignore does not hide a new migration, an API file or a compose", (t) => {
  const { sh, drift } = repo(t);
  sh("printf 'migrations/002.sql\\nsrc/api/\\ncompose.yaml\\n' >> .gitignore");
  sh("echo 'drop table users;' > migrations/002.sql && echo x > src/api/new.ts");
  sh("mkdir sub && echo 'services: {}' > sub/compose.yaml");
  assert.deepEqual(drift.changed(), ["migrations/002.sql", "src/api/new.ts", "sub/compose.yaml"]);
});

test("AC-20: ignored node_modules, dist and __pycache__ inside table paths are not a change", (t) => {
  const { sh, drift } = repo(t);
  sh("echo __pycache__ >> .gitignore");
  sh("mkdir -p src/api/__pycache__ src/api/dist node_modules/x");
  sh("echo a > src/api/__pycache__/a.pyc && echo a > src/api/dist/a.js && echo 'services: {}' > node_modules/x/compose.yaml");
  assert.deepEqual(drift.changed(), []);
});

test("AC-20: an ignored compose in .venv, venv, vendor and target is not a change", (t) => {
  const { sh, drift } = repo(t);
  sh("printf '.venv\\nvenv\\nvendor\\ntarget\\n' >> .gitignore");
  sh("mkdir -p .venv/bin venv/bin sub/vendor/x target/debug");
  sh("echo a > .venv/bin/docker-compose && echo a > venv/bin/docker-compose");
  sh("echo 'services: {}' > sub/vendor/x/compose.yaml && echo a > target/debug/docker-compose.yml");
  assert.deepEqual(drift.changed(), []);
});

test("AC-20: a target folder inside a table path and a foreign-looking prefix do not hide a file", (t) => {
  const { sh, drift } = repo(t);
  sh("printf 'src/api/target\\ntargets\\n' >> .gitignore && mkdir -p src/api/target targets");
  sh("echo x > src/api/target/route.ts && echo 'services: {}' > targets/compose.yaml");
  assert.deepEqual(drift.changed(), ["src/api/target/route.ts", "targets/compose.yaml"]);
});

test("AC-20: .gitignore does not hide new dependencies in package.json and Cargo.toml", (t) => {
  const { sh, drift } = repo(t);
  sh("echo hidden/ >> .gitignore && mkdir -p hidden/js hidden/rs hidden/empty");
  sh(`echo '{"dependencies":{"ioredis":"5"}}' > hidden/js/package.json`);
  sh(`printf '[dependencies]\\nserde = "1"\\n' > hidden/rs/Cargo.toml`);
  sh(`echo '{"type":"commonjs"}' > hidden/empty/package.json`);
  assert.deepEqual(drift.changed(), ["hidden/js/package.json", "hidden/rs/Cargo.toml"]);
});

test("AC-20: ignored manifests in .venv, venv, vendor and target are not a change, in table paths they are", (t) => {
  const { sh, drift } = repo(t);
  sh("printf '.venv\\nvenv\\nvendor\\ntarget\\n' >> .gitignore");
  sh("mkdir -p .venv/lib/x venv/x vendor/x target/package/demo src/api/vendor");
  sh(`for d in .venv/lib/x venv/x vendor/x; do echo '{"dependencies":{"a":"1"}}' > $d/package.json; done`);
  sh(`printf '[dependencies]\\nserde = "1"\\n' > target/package/demo/Cargo.toml`);
  assert.deepEqual(drift.changed(), []);
  sh(`echo '{"dependencies":{"a":"1"}}' > src/api/vendor/package.json`);
  assert.deepEqual(drift.changed(), ["src/api/vendor/package.json"]);
});

test("AC-20: ignored manifests and compose in build, .next and .output after a build are not a change", (t) => {
  const { sh, drift } = repo(t);
  sh("printf 'build\\n.next\\n.output\\nbuilds\\n' >> .gitignore");
  sh("mkdir -p build .next/standalone sub/.output/server builds");
  sh(`for d in build .next/standalone sub/.output/server; do echo '{"dependencies":{"a":"1"}}' > $d/package.json; done`);
  sh("echo 'services: {}' > build/compose.yaml");
  assert.deepEqual(drift.changed(), []);
  sh(`echo '{"dependencies":{"a":"1"}}' > builds/package.json`);
  assert.deepEqual(drift.changed(), ["builds/package.json"]);
});

test("ADR-0032: editing an import in api/ is not a change, editing the body is", (t) => {
  const { sh, drift } = repo(t);
  sh(`sed -i '1i import { a } from "./a.ts";\\nimport type {\\n  B,\\n} from "../b.ts";' src/api/users.ts`);
  assert.deepEqual(drift.changed(), []);
  sh(`sed -i 's|"./a.ts";|"./a.ts"; drop();|' src/api/users.ts`);
  assert.deepEqual(drift.changed(), ["src/api/users.ts"]);
  sh("git checkout -q -- . && sed -i 's/1/2/' src/api/users.ts");
  assert.deepEqual(drift.changed(), ["src/api/users.ts"]);
});

test("ADR-0032: autorun files are seen, .gitignore does not hide them", (t) => {
  const { sh, drift } = repo(t);
  sh("printf '.githooks\\n.husky\\n.github\\n.gitlab-ci.yml\\n' >> .gitignore");
  sh("mkdir -p .githooks .husky .github/workflows && echo x > .githooks/pre-commit && echo x > .husky/pre-push");
  sh("echo x > .github/workflows/ci.yml && echo x > .gitlab-ci.yml && echo x > .github/CODEOWNERS");
  assert.deepEqual(drift.changed(), [".githooks/pre-commit", ".github/workflows/ci.yml", ".gitlab-ci.yml", ".husky/pre-push"]);
});

test("ADR-0032: outside apiPaths only lines with an /api/ route matter", (t) => {
  const { sh, drift } = repo(t);
  sh(`echo 'app.post("/api/orders", create);' >> src/app.ts`);
  assert.deepEqual(drift.changed(), ["src/app.ts"]);
  sh("git checkout -q -- .");
  assert.deepEqual(drift.changed(), []);
  sh(`sed -i 's/1/2/' src/app.ts && echo 'import x from "./api/x.ts";' >> src/app.ts`);
  assert.deepEqual(drift.changed(), []);
});

test("ADR-0032: new code with a route is a change; code without a route, a test and text are not, nor is deletion", (t) => {
  const { sh, drift } = repo(t);
  sh(`echo 'x' > src/plain.ts && echo 'get("/api/a")' > src/a.test.ts && echo 'see /api/a' > notes.md`);
  assert.deepEqual(drift.changed(), []);
  sh("rm src/plain.ts src/a.test.ts notes.md");
  assert.deepEqual(drift.changed(), []);
  sh(`echo 'get("/api/a")' > src/routes.py`);
  assert.deepEqual(drift.changed(), ["src/routes.py"]);
  sh("rm src/routes.py");
  assert.deepEqual(drift.changed(), []);
});

test("ADR-0032: rules over text", () => {
  assert.equal(withoutImports('import a from "a"\nimport * as b from \'b\';\nimport "c";\nrun();\n'), 'import "c";\nrun();\n');
  assert.equal(routeLines(`  b("/api/b")\na('/api/a')\nGET /api/c\n<Route path=</api/d\n(/api/e/)\n"./api/x"\n"/apis/"`),
    `(/api/e/)\n<Route path=</api/d\nGET /api/c\na('/api/a')\nb("/api/b")`);
});

test("ADR-0032: .gitignore does not hide new code with a route outside apiPaths, build output is not a change", (t) => {
  const { sh, drift } = repo(t);
  sh("printf 'hidden/\\nbuild\\n.next\\nout\\n.venv\\ncoverage\\n' >> .gitignore");
  sh("mkdir -p hidden build .next/server out .venv/lib/site-packages coverage");
  sh(`for d in build .next/server out .venv/lib/site-packages coverage; do echo 'get("/api/a")' > $d/a.js; done`);
  sh("echo x > hidden/plain.ts");
  assert.deepEqual(drift.changed(), []);
  sh(`echo 'get("/api/a")' > hidden/routes.ts`);
  assert.deepEqual(drift.changed(), ["hidden/routes.ts"]);
});

test("ADR-0032: a script writing to .git/hooks is seen, *.sample files are not", (t) => {
  const { sh, drift } = repo(t);
  sh("mkdir -p .git/hooks && echo x > .git/hooks/pre-push.sample");
  assert.deepEqual(drift.changed(), []);
  sh("printf 'echo x > .git/hooks/pre-commit\\n' > setup.sh && sh setup.sh");
  assert.deepEqual(drift.changed(), [".git/hooks/pre-commit"]);
  sh("rm .git/hooks/pre-commit");
  assert.deepEqual(drift.changed(), []);
});

test("ADR-0032: hooks are seen from a subfolder, a worktree and a submodule", (t) => {
  const { cwd, sh } = repo(t);
  sh("git worktree add -q wt && git -c protocol.file.allow=always submodule add -q \"$PWD\" mod 2>&1");
  for (const [dir, hooks] of [
    ["src", "../.git/hooks"],
    ["wt", "../.git/hooks"],
    ["mod", "../.git/modules/mod/hooks"],
  ] as const) {
    const drift = makeDrift(join(cwd, dir), rules);
    sh(`echo x > ${dir}/${hooks}/pre-commit`);
    assert.deepEqual(drift.changed(), [`${hooks}/pre-commit`], dir);
    drift.accept([`${hooks}/pre-commit`]);
    assert.deepEqual(drift.changed(), [], dir);
    sh(`rm ${dir}/${hooks}/pre-commit`);
  }
});
