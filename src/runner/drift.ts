// Вторая проверка после фильтра (SPEC §6, ADR-0009): рабочее дерево против последнего разрешённого состояния.
// Сравниваются файлы на диске, а не коммиты, поэтому коммит самого Claude ничего не скрывает.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import type { DriftTracker, Rules } from "../contract.ts";

const COMPOSE = /^(docker-compose.*|compose.*\.ya?ml)$/;
const DISPOSABLE = /(^|\/)(node_modules|dist)(\/|$)/;
// Чужие папки зависимостей и сборки: игнорируемый compose или манифест в них кладёт установщик, а не Claude.
const FOREIGN = /(^|\/)(\.?venv|vendor|target|build|\.next|\.output)\//;
const NPM_SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies",
  "bundleDependencies", "bundledDependencies"];
const CARGO_SECTION = /(^|\.)(dev-|build-)?dependencies(\.|$)/;
// То, что запускается само (ADR-0032): этот список общий с watch. Хуки из `.git/` git не перечисляет.
const AUTORUN_DIRS = [".githooks", ".husky", ".github/workflows"];
const GIT_HOOKS = ".git/hooks";
const AUTORUN_FILE = ".gitlab-ci.yml";
const literal = (name: string) => name.replaceAll(".", "\\.");
/** Сама папка автозапуска или файл в ней. */
export const AUTORUN = new RegExp(
  `(^|/)(${[...AUTORUN_DIRS, GIT_HOOKS].map(literal).join("|")})(/|$)|(^|/)${literal(AUTORUN_FILE)}$`);
const CODE_TYPES = ["ts", "js", "mjs", "tsx", "jsx", "py", "rs", "go"];
export const CODE = new RegExp(`\\.(${CODE_TYPES.join("|")})$`);
// Игнорируемый код с маршрутами здесь (и в FOREIGN) пишут сборка и установщик: скрытые папки, отчёты.
// ponytail: спрятанный в такую папку маршрут не виден; понадобится — снимок её содержимого до сборки.
const GENERATED = /(^|\/)(\.[^/]+|out|coverage|site-packages)\//;
export const TEST = /(^|\/)(tests?|__tests__|e2e)\/|[._](test|spec)\.\w+$|_test\.(go|py)$|(^|\/)test_[^/]*\.py$/;
// `import … from "…"` целиком, в том числе на нескольких строках; код после него на той же строке не съедается.
const IMPORT = /^[ \t]*import\s[^;'"`()=]*?\bfrom[ \t]*(["'])[^"'\n]*\1[ \t]*;?[ \t]*(\r?\n|$)/gm;
const ROUTE = /["'`\s<(]\/api\//;

/** Текст без строк `import … from …`: их правка в API — не изменение. */
export const withoutImports = (text: string): string => text.replace(IMPORT, "");

/** Отсортированный набор строк с маршрутом `/api/`; пустая строка — маршрутов нет. */
export const routeLines = (text: string): string =>
  [...new Set(text.split("\n").filter((line) => ROUTE.test(line)).map((line) => line.trim()))].sort().join("\n");

/** `./migrations/` → `migrations`; корень проекта → `.`. */
const clean = (root: string) => root.replace(/^\.\//, "").replace(/\/+$/, "") || ".";

/** Путь лежит в одной из папок (или сам назван) из списка. */
function under(path: string, roots: string[]): boolean {
  return roots.map(clean).some((root) => root === "." || path === root || path.startsWith(`${root}/`));
}

function npmDependencies(text: string): string {
  try {
    const manifest = JSON.parse(text) as Record<string, unknown>;
    return JSON.stringify(NPM_SECTIONS.map((section) =>
      Object.entries((manifest[section] ?? {}) as object).sort(([a], [b]) => a.localeCompare(b))));
  } catch {
    return text; // не разобрать — любое изменение считаем изменением зависимостей
  }
}

/** Строки разделов зависимостей без комментариев и пустых строк. */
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

  // Где git ищет хуки: в worktree, подмодуле и из подпапки это не `.git/hooks` рядом с cwd. Путь от настоящего
  // cwd: git отдаёт путь без симлинков.
  const base = realpathSync(cwd);
  const hooksDir = relative(base, resolve(base, git("rev-parse", "--git-path", "hooks").replace(/\n$/, "")));

  const inTable = (path: string) =>
    basename(path) === "package.json" || basename(path) === "Cargo.toml" || COMPOSE.test(basename(path)) ||
    AUTORUN.test(path) || path.startsWith(`${hooksDir}/`) ||
    under(path, rules.schemaPaths) || under(path, rules.apiPaths);

  /** Отпечаток того, что в файле важно; null — файла нет. Вне таблицы — маршруты в коде, иначе только, есть ли он. */
  const read = (path: string): string | null => {
    const full = join(base, path);
    try {
      const stat = lstatSync(full);
      if (stat.isDirectory()) return null;
      if (!inTable(path)) {
        if (!stat.isFile() || !CODE.test(path) || TEST.test(path)) return "";
        return routeLines(readFileSync(full, "latin1")); // latin1 не склеивает разные байты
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

  // Где `.gitignore` не действует: Claude дописывает его сам.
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
    ...CODE_TYPES.map((type) => `:(glob)**/*.${type}`), // новый код с маршрутом вне apiPaths
  ];
  const ignored = () =>
    listed("--others", "--ignored", "--exclude-standard", "--", ...unhideable)
      .filter((path) => !/(^|\/)__pycache__\//.test(path))
      .filter((path) => !FOREIGN.test(path) || under(path, roots))
      .filter((path) => inTable(path) || (!GENERATED.test(path) && Boolean(read(path))));

  const hooks = (): string[] => {
    try {
      return readdirSync(join(base, hooksDir), { recursive: true, encoding: "utf8" })
        .filter((name) => !name.endsWith(".sample")) // образцы git не запускает
        .map((name) => `${hooksDir}/${name}`);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ENOENT" || code === "ENOTDIR") return [];
      throw error;
    }
  };

  /** Файлы под git (удаление любого — решение), новые файлы из таблицы и новый код с маршрутами. */
  const present = () => [
    ...listed("--cached"),
    ...listed("--others", "--exclude-standard").filter((path) => inTable(path) || Boolean(read(path))),
    ...ignored(),
    ...hooks(),
  ];

  /** Разрешённое состояние: только существующие файлы. */
  const allowed = new Map<string, string>();
  const allow = (path: string) => {
    const state = read(path);
    if (state === null) allowed.delete(path);
    else allowed.set(path, state);
  };
  present().forEach(allow);

  let found = new Set<string>();

  const known = () => [...new Set([...allowed.keys(), ...present()])];

  /** Новый манифест без зависимостей и новый код без маршрутов ничего не меняют. */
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
      // Вне таблицы появление файла без маршрутов — не изменение, но с этого момента видно его удаление.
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
