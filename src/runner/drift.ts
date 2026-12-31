// The second check after the filter (SPEC §6, ADR-0009): the working tree against the last allowed state.
// It compares files on disk, not commits, so a commit by Claude itself hides nothing.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import type { DriftTracker, Rules } from "../contract.ts";

const COMPOSE = /^(docker-compose.*|compose.*\.ya?ml)$/;
const DISPOSABLE = /(^|\/)(node_modules|dist)(\/|$)/;
// Third-party dependency and build folders: an ignored compose or manifest there comes from an installer, not Claude.
const FOREIGN = /(^|\/)(\.?venv|vendor|target|build|\.next|\.output)\//;
const NPM_SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies",
  "bundleDependencies", "bundledDependencies"];
const CARGO_SECTION = /(^|\.)(dev-|build-)?dependencies(\.|$)/;
// What runs by itself (ADR-0032): this list is shared with watch. git does not list hooks from `.git/`.
const AUTORUN_DIRS = [".githooks", ".husky", ".github/workflows"];
const GIT_HOOKS = ".git/hooks";
const AUTORUN_FILE = ".gitlab-ci.yml";
const literal = (name: string) => name.replaceAll(".", "\\.");
/** The autorun folder itself or a file in it. */
export const AUTORUN = new RegExp(
  `(^|/)(${[...AUTORUN_DIRS, GIT_HOOKS].map(literal).join("|")})(/|$)|(^|/)${literal(AUTORUN_FILE)}$`);
const CODE_TYPES = ["ts", "js", "mjs", "tsx", "jsx", "py", "rs", "go"];
export const CODE = new RegExp(`\\.(${CODE_TYPES.join("|")})$`);
// Ignored code with routes here (and in FOREIGN) is written by builds and installers: hidden folders, reports.
// ponytail: a route hidden in such a folder is not seen; if needed, snapshot its contents before the build.
const GENERATED = /(^|\/)(\.[^/]+|out|coverage|site-packages)\//;
export const TEST = /(^|\/)(tests?|__tests__|e2e)\/|[._](test|spec)\.\w+$|_test\.(go|py)$|(^|\/)test_[^/]*\.py$/;
// A whole `import … from "…"`, also multiline; code after it on the same line is not eaten.
const IMPORT = /^[ \t]*import\s[^;'"`()=]*?\bfrom[ \t]*(["'])[^"'\n]*\1[ \t]*;?[ \t]*(\r?\n|$)/gm;
const ROUTE = /["'`\s<(]\/api\//;

/** Text without `import … from …` lines: editing them in an API is not a change. */
export const withoutImports = (text: string): string => text.replace(IMPORT, "");

/** Sorted set of lines with an `/api/` route; an empty string means no routes. */
export const routeLines = (text: string): string =>
  [...new Set(text.split("\n").filter((line) => ROUTE.test(line)).map((line) => line.trim()))].sort().join("\n");

/** `./migrations/` → `migrations`; the project root → `.`. */
const clean = (root: string) => root.replace(/^\.\//, "").replace(/\/+$/, "") || ".";

/** The path lies in one of the listed folders (or is listed itself). */
function under(path: string, roots: string[]): boolean {
  return roots.map(clean).some((root) => root === "." || path === root || path.startsWith(`${root}/`));
}

function npmDependencies(text: string): string {
  try {
    const manifest = JSON.parse(text) as Record<string, unknown>;
    return JSON.stringify(NPM_SECTIONS.map((section) =>
      Object.entries((manifest[section] ?? {}) as object).sort(([a], [b]) => a.localeCompare(b))));
  } catch {
    return text; // cannot parse: treat any change as a dependency change
  }
}

/** Lines of the dependency sections without comments and empty lines. */
function cargoDependencies(text: string): string {
  let section = "";
  const found: string[] = [];
  for (const line of text.split("\n").map((raw) => raw.trim())) {
    if (line === "" || line.startsWith("#")) continue;
    const header = /^\[\[?([^\]]+)\]/.exec(line);
    if (header) section = header[1]!;
    if (CARGO_SECTION.test(section)) found.push(line);
  }
  return found.join("\n");
}

export function makeDrift(cwd: string, rules: Rules): DriftTracker {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const listed = (...flags: string[]) =>
    git("ls-files", "-z", ...flags)
      .split("\0")
      .filter((path) => path !== "" && !DISPOSABLE.test(path));

  // Where git looks for hooks: in a worktree, submodule or subfolder it is not `.git/hooks` next to cwd. The path
  // is taken from the real cwd: git returns it without symlinks.
  const base = realpathSync(cwd);
  const hooksDir = relative(base, resolve(base, git("rev-parse", "--git-path", "hooks").replace(/\n$/, "")));

  const inTable = (path: string) =>
    basename(path) === "package.json" || basename(path) === "Cargo.toml" || COMPOSE.test(basename(path)) ||
    AUTORUN.test(path) || path.startsWith(`${hooksDir}/`) ||
    under(path, rules.schemaPaths) || under(path, rules.apiPaths);

  /** Fingerprint of what matters in a file; null: no file. Outside the table: routes in code, else only existence. */
  const read = (path: string): string | null => {
    const full = join(base, path);
    try {
      const stat = lstatSync(full);
      if (stat.isDirectory()) return null;
      if (!inTable(path)) {
        if (!stat.isFile() || !CODE.test(path) || TEST.test(path)) return "";
        return routeLines(readFileSync(full, "latin1")); // latin1 does not merge different bytes
      }
      if (stat.isSymbolicLink()) return `link:${readlinkSync(full)}`;
      const content = readFileSync(full);
      if (basename(path) === "package.json") return npmDependencies(content.toString());
      if (basename(path) === "Cargo.toml") return cargoDependencies(content.toString());
      const api = under(path, rules.apiPaths) && !under(path, rules.schemaPaths) && !AUTORUN.test(path);
      return createHash("sha256")
        .update(api ? withoutImports(content.toString("latin1")) : content, "latin1")
        .digest("hex");
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ENOENT" || code === "ENOTDIR") return null;
      throw error;
    }
  };

  // Where `.gitignore` has no effect: Claude appends to it itself.
  const roots = [...rules.schemaPaths, ...rules.apiPaths];
  const unhideable = [
    ...roots.map((root) => `:(literal)${clean(root)}`),
    ":(glob)**/package.json",
    ":(glob)**/Cargo.toml",
    ":(glob)**/docker-compose*",
    ":(glob)**/compose*.yml",
    ":(glob)**/compose*.yaml",
    ...AUTORUN_DIRS.map((dir) => `:(glob)**/${dir}/**`),
    `:(glob)**/${AUTORUN_FILE}`,
    ...CODE_TYPES.map((type) => `:(glob)**/*.${type}`), // new code with a route outside apiPaths
  ];
  const ignored = () =>
    listed("--others", "--ignored", "--exclude-standard", "--", ...unhideable)
      .filter((path) => !/(^|\/)__pycache__\//.test(path))
      .filter((path) => !FOREIGN.test(path) || under(path, roots))
      .filter((path) => inTable(path) || (!GENERATED.test(path) && Boolean(read(path))));

  const hooks = (): string[] => {
    try {
      return readdirSync(join(base, hooksDir), { recursive: true, encoding: "utf8" })
        .filter((name) => !name.endsWith(".sample")) // git does not run the samples
        .map((name) => `${hooksDir}/${name}`);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ENOENT" || code === "ENOTDIR") return [];
      throw error;
    }
  };

  /** Files under git (deleting any is a decision), new files from the table and new code with routes. */
  const present = () => [
    ...listed("--cached"),
    ...listed("--others", "--exclude-standard").filter((path) => inTable(path) || Boolean(read(path))),
    ...ignored(),
    ...hooks(),
  ];

  /** The allowed state: existing files only. */
  const allowed = new Map<string, string>();
  const allow = (path: string) => {
    const state = read(path);
    if (state === null) allowed.delete(path);
    else allowed.set(path, state);
  };
  present().forEach(allow);

  let found = new Set<string>();

  const known = () => [...new Set([...allowed.keys(), ...present()])];

  /** A new manifest without dependencies and new code without routes change nothing. */
  const blank = (path: string): string | null => {
    if (!inTable(path)) return "";
    if (basename(path) === "package.json") return npmDependencies("{}");
    return basename(path) === "Cargo.toml" ? cargoDependencies("") : null;
  };

  const differs = (path: string) => {
    const before = allowed.get(path) ?? null;
    const now = read(path);
    return before !== now && !(before === null && now === blank(path));
  };

  return {
    changed: () => {
      const all = known();
      // Outside the table a new file without routes is not a change, but from now on its deletion is seen.
      all.filter((path) => !inTable(path) && !allowed.has(path) && !read(path)).forEach(allow);
      const paths = all.filter(differs).sort();
      found = new Set(paths);
      return paths;
    },
    accept: (paths) => {
      if (!paths) return known().filter((path) => !found.has(path)).forEach(allow);
      const roots = paths.map((path) => relative(cwd, resolve(cwd, path)));
      for (const path of known().filter((candidate) => under(candidate, roots))) {
        allow(path);
        found.delete(path);
      }
    },
  };
}
