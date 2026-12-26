// Что считать решением (SPEC §6). Чистая функция: диск и git не читает, всё приходит в WatchContext.
// Разбор shell приблизительный: обход через скрипт ловит drift (ADR-0009).
import { posix } from "node:path";
import type { Category, Classify, WatchContext } from "../contract.ts";

/** От самой строгой категории к самой мягкой. */
const STRICTNESS: Category[] = ["irreversible", "delete", "schema", "service", "public_api", "dependency"];

function strictest(found: (Category | null)[]): Category | null {
  return STRICTNESS.find((category) => found.includes(category)) ?? null;
}

// --- разбор shell

type Command = { words: string[]; redirects: string[]; heredocs: string[] };

/** Конец `$( … )`: индекс парной скобки с учётом кавычек и вложенности. */
function closing(script: string, from: number): number {
  let depth = 1;
  let quote = "";
  for (let i = from; i < script.length; i++) {
    const char = script[i];
    if (char === "\\" && quote !== "'") i++;
    else if (quote) {
      if (char === quote) quote = "";
    } else if (char === "'" || char === '"') quote = char;
    else if (char === "(") depth++;
    else if (char === ")" && --depth === 0) return i;
  }
  return script.length;
}

/** Делит по `&&`, `||`, `;`, `|`, `&`, переводам строк и скобкам; кавычки не режет. */
function parse(script: string): Command[] {
  const commands: Command[] = [];
  const nested: string[] = [];
  const pending: { end: string; into: string[] }[] = [];
  let command: Command = { words: [], redirects: [], heredocs: [] };
  let word: string | null = null;
  let target: "words" | "redirects" | "heredoc" = "words";
  let quote = "";

  const add = (text: string) => (word = (word ?? "") + text);
  const endWord = () => {
    if (word === null) return;
    if (target === "heredoc") pending.push({ end: word, into: command.heredocs });
    else command[target].push(word);
    word = null;
    target = "words";
  };
  const endCommand = () => {
    endWord();
    if (command.words.length || command.redirects.length) commands.push(command);
    command = { words: [], redirects: [], heredocs: [] };
    target = "words";
  };

  for (let i = 0; i < script.length; i++) {
    const char = script.charAt(i);
    const next = script.charAt(i + 1);
    if (quote === "'") {
      if (char === "'") quote = "";
      else add(char);
    } else if (char === "\\") {
      if (next !== "\n") add(next);
      i++;
    } else if (char === "$" && next === "(") {
      const end = closing(script, i + 2);
      nested.push(script.slice(i + 2, end));
      add("$()");
      i = end;
    } else if (char === "`") {
      const end = script.indexOf("`", i + 1);
      nested.push(script.slice(i + 1, end < 0 ? script.length : end));
      add("$()");
      i = end < 0 ? script.length : end;
    } else if (quote === '"') {
      if (char === '"') quote = "";
      else add(char);
    } else if (char === "'" || char === '"') {
      quote = char;
      add("");
    } else if (char === " " || char === "\t") {
      endWord();
    } else if (char === "#" && word === null) {
      const end = script.indexOf("\n", i);
      i = (end < 0 ? script.length : end) - 1;
    } else if (char === ">" || char === "<" || (char === "&" && next === ">")) {
      if (word !== null && /^\d+$/.test(word)) word = null; // номер потока в `2>`
      endWord();
      const operator = /^(<<<|<<-?|&>>?|>>|>&|>\||<&|<>|>|<)/.exec(script.slice(i))?.[0] ?? char;
      target = operator === "<<" || operator === "<<-" ? "heredoc" : "redirects";
      i += operator.length - 1;
    } else if (char === "\n") {
      endWord();
      // Тела heredoc начинаются со следующей строки — это данные, а не команды.
      for (const { end, into } of pending.splice(0)) {
        const body: string[] = [];
        while (i < script.length) {
          const stop = script.indexOf("\n", i + 1);
          const line = script.slice(i + 1, stop < 0 ? script.length : stop);
          i = stop < 0 ? script.length : stop;
          if (line.trim() === end) break;
          body.push(line);
        }
        into.push(body.join("\n"));
      }
      endCommand();
    } else if (";|&()".includes(char)) {
      endCommand();
    } else add(char);
  }
  endCommand();
  return [...commands, ...nested.flatMap(parse)];
}

// --- программа и аргументы

const KEYWORDS = new Set(["{", "}", "!", "if", "then", "else", "elif", "do", "while", "until"]);
/** Обёртки перед настоящей командой и их флаги со значением. */
const WRAPPERS: Record<string, string[]> = {
  sudo: ["-u", "-g", "-C", "-D"], env: ["-u", "-C"], nohup: [], time: [], command: [], exec: [], stdbuf: [],
  nice: ["-n"], timeout: ["-s", "-k", "--signal", "--kill-after"], xargs: ["-I", "-n", "-P", "-L", "-d", "-E"],
  npx: ["-p", "--package"], bunx: [],
};

/** Отбрасывает ведущие флаги вместе с их значениями. */
function skipFlags(args: string[], withValue: string[]): string[] {
  let i = 0;
  while (i < args.length && args[i]!.startsWith("-")) i += withValue.includes(args[i]!) ? 2 : 1;
  return args.slice(i);
}

/** Аргументы без флагов и их значений. */
function positional(args: string[], withValue: string[] = []): string[] {
  const result: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--") return [...result, ...args.slice(i + 1)];
    if (withValue.includes(args[i]!)) i++;
    else if (!args[i]!.startsWith("-")) result.push(args[i]!);
  }
  return result;
}

/** Имя программы и аргументы без присваиваний, ключевых слов и обёрток. */
function unwrap(words: string[]): [string, string[]] {
  let rest = words;
  for (;;) {
    const first = rest[0];
    if (first === undefined) return ["", []];
    const name = posix.basename(first);
    if (KEYWORDS.has(first) || /^\w+\+?=/.test(first)) rest = rest.slice(1);
    else if (Object.hasOwn(WRAPPERS, name)) {
      rest = skipFlags(rest.slice(1), WRAPPERS[name]!);
      if (name === "timeout") rest = rest.slice(1); // длительность
    } else if (["bundle", "poetry", "uv"].includes(name) && ["exec", "run"].includes(rest[1] ?? "")) {
      rest = skipFlags(rest.slice(2), []);
    } else if (/^python[\d.]*$/.test(name) && rest[1] === "-m") rest = rest.slice(2);
    else return [name, rest.slice(1)];
  }
}

// --- защищённые пути (INV-18)

const PROTECTED = [
  /\/opt\/deputy(?![\w-])/,
  /(^|[^\w.-])\.claude(\.json)?(?![\w-])/, // настройки Claude: .claude/, ~/.claude.json
  /\/etc\/claude-code(?![\w-])/,
  /CLAUDE_CONFIG_DIR/,
];

function isProtected(word: string, dir: string, root: string): boolean {
  const path = posix.resolve(dir, word.slice(word.indexOf("=") + 1));
  // Путь внутри проекта берётся от корня: сам проект может лежать внутри .claude/worktrees.
  const local = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
  return PROTECTED.some((pattern) => pattern.test(word) || pattern.test(local));
}

// --- удаление

const DISPOSABLE = /(^|\/)(node_modules|dist)(\/|$)/;

function braces(path: string): string[] {
  const match = /\{([^{}]*,[^{}]*)\}/.exec(path);
  if (!match) return [path];
  const [head, tail] = [path.slice(0, match.index), path.slice(match.index + match[0].length)];
  return match[1]!.split(",").flatMap((part) => braces(head + part + tail));
}

function globToRegExp(glob: string): RegExp {
  const source = glob.replace(/\*\*|\*|\?|[.+^${}()|[\]\\]/g, (token) =>
    token === "**" ? ".*" : token === "*" ? "[^/]*" : token === "?" ? "[^/]" : `\\${token}`);
  return new RegExp(`^${source}(/|$)`);
}

/** Задевает ли цель `rm` хоть один файл под git, кроме node_modules и dist. */
function hitsTracked(target: string, ctx: WatchContext): boolean {
  return braces(target).some((variant) => {
    const relative = posix.relative(ctx.cwd, variant);
    // Сам корень или папка выше него — под удар попадает всё.
    const everything = relative === "" || /^\.\.(\/\.\.)*$/.test(relative);
    const pattern = globToRegExp(relative);
    return [...ctx.tracked].some((file) => !DISPOSABLE.test(file) && (everything || pattern.test(file)));
  });
}

// --- таблица SPEC §6

const NODE_FLAGS = ["--prefix", "-w", "--workspace", "--registry", "--omit", "--include", "--cache", "--tag",
  "--filter", "-F", "-C", "--dir", "--cwd"];
const PIP_FLAGS = ["-r", "--requirement", "-c", "--constraint", "-e", "--editable", "-i", "--index-url",
  "--extra-index-url", "-t", "--target", "-f", "--find-links", "--prefix", "--root", "--python"];
const GIT_FLAGS = ["-C", "-c", "--git-dir", "--work-tree", "--namespace"];
const NODE_DEPENDENCY: Record<string, string[]> = {
  npm: ["i", "install", "add", "uninstall", "remove", "rm", "un"],
  pnpm: ["i", "install", "add", "remove", "rm", "uninstall"],
  yarn: ["add", "remove"],
};
/** Изменяющие команды миграций; чтение и статус сюда не входят. */
const MIGRATIONS: Record<string, RegExp> = {
  prisma: /^(migrate (dev|deploy|reset|resolve)|db (push|execute))\b/,
  knex: /^(migrate:(latest|up|down|rollback|make)|seed:run)\b/,
  "drizzle-kit": /^(generate|migrate|push|drop|up)\b/,
  sequelize: /^db:(migrate(?!:status)|seed|drop|create)/,
  "sequelize-cli": /^db:(migrate(?!:status)|seed|drop|create)/,
  typeorm: /^(migration:(run|revert|generate|create)|schema:(sync|drop))\b/,
  alembic: /^(upgrade|downgrade|revision|stamp|merge)\b/,
  "manage.py": /^(migrate|makemigrations|flush)\b/,
  rails: /^db:(migrate(?!:status)|rollback|schema:load|reset|drop|setup)/,
  rake: /^db:(migrate(?!:status)|rollback|schema:load|reset|drop|setup)/,
  diesel: /^(migration (run|revert|redo|generate)|database (reset|setup))\b/,
  sqlx: /^(migrate (run|revert|add)|database (reset|drop|create))\b/,
  flyway: /^(migrate|clean|undo|repair|baseline)\b/,
  supabase: /^(db (push|reset)|migration (new|up|repair|squash))\b/,
  dbmate: /^(up|down|new|migrate|rollback|drop|create)\b/,
  goose: /\b(up|up-by-one|up-to|down|down-to|redo|reset|create)\b/,
  migrate: /\b(up|down|force|drop|goto|create)\b/,
};

function migration(program: string, args: string[]): Category | null {
  if (/^python[\d.]*$/.test(program)) [program = "", ...args] = [posix.basename(args[0] ?? ""), ...args.slice(1)];
  if (args.some((arg) => ["--plan", "--check", "--dry-run", "--help", "-h"].includes(arg))) return null;
  const pattern = Object.hasOwn(MIGRATIONS, program) ? MIGRATIONS[program]! : null;
  return pattern?.test(positional(args).join(" ")) ? "schema" : null;
}

/** npm, pnpm, yarn: зависимости, публикация, скрипты миграций и запуск бинарей. */
function nodeManager(program: string, args: string[]): Category | null {
  const [sub = "", ...rest] = positional(args, NODE_FLAGS);
  const after = args.slice(args.indexOf(sub) + 1);
  if (sub === "publish") return "irreversible";
  // Локальный путь (`.`, `./pkg`) — не имя пакета.
  if (NODE_DEPENDENCY[program]!.includes(sub)) return rest.some((name) => !/^[./]/.test(name)) ? "dependency" : null;
  if (sub === "exec" || sub === "dlx") return inspect(skipFlags(after, []));
  if (sub === "run" || sub === "run-script") return scriptName(rest[0] ?? "");
  // `pnpm prisma …`, `yarn db:migrate` — бинарь или скрипт без `run`.
  return program === "npm" ? null : (scriptName(sub) ?? inspect([sub, ...after]));
}

function scriptName(name: string): Category | null {
  return /migrat/i.test(name) && !/status|list|check/i.test(name) ? "schema" : null;
}

/** `git rm` здесь не виден: его цели проверяет `removed`. */
function git(args: string[]): Category | null {
  const [sub] = skipFlags(args, GIT_FLAGS);
  if (sub === "push") return "irreversible";
  return sub === "clean" ? "delete" : null;
}

/** Категория по самой команде, без учёта путей. */
function inspect(words: string[]): Category | null {
  const [program, args] = unwrap(words);
  const [first, second] = positional(args);
  switch (program) {
    case "git":
      return git(args);
    case "gh": {
      const [group] = skipFlags(args, ["-R", "--repo"]);
      return group === "pr" || group === "release" ? "irreversible" : null;
    }
    case "npm":
    case "pnpm":
    case "yarn":
      return nodeManager(program, args);
    case "fly":
    case "flyctl":
      return first === "deploy" ? "irreversible" : null;
    case "docker":
      if (first === "push") return "irreversible";
      return first === "run" || (first === "container" && second === "run") ? "service" : null;
    case "apt":
    case "apt-get":
      return first === "install" ? "service" : null;
    case "cargo":
      if (first === "publish") return "irreversible";
      return first === "add" || first === "remove" ? "dependency" : null;
    case "pip":
    case "pip3": {
      const [sub, ...names] = positional(args, PIP_FLAGS);
      return sub === "install" && names.some((name) => !/^[./]/.test(name)) ? "dependency" : null;
    }
    case "uv":
      return first === "pip" ? inspect(["pip", ...args.slice(args.indexOf("pip") + 1)]) : null;
    case "twine":
      return first === "upload" ? "irreversible" : null;
    case "claude": // `claude config set`, `claude mcp add` меняют настройки
      return first === "config" || first === "mcp" || first === "plugin" ? "irreversible" : null;
    case "mail":
    case "mailx":
    case "sendmail":
    case "stripe": // письма и платежи
      return "irreversible";
    default:
      return migration(program, args);
  }
}

/** Цели `rm` и `git rm`; `git -C <папка>` меняет, откуда они считаются. */
function removed(program: string, args: string[], dir: string): string[] {
  if (program === "rm") return positional(args).map((target) => resolveTarget(dir, target));
  if (program !== "git") return [];
  const [sub, ...rest] = skipFlags(args, GIT_FLAGS);
  if (sub !== "rm" || rest.includes("--dry-run") || rest.includes("-n")) return [];
  const flags = args.slice(0, args.indexOf(sub));
  const base = flags.reduce((from, flag, i) => (flags[i - 1] === "-C" ? posix.resolve(from, flag) : from), dir);
  return positional(rest).map((target) => resolveTarget(base, target));
}

function resolveTarget(dir: string, target: string): string {
  return posix.resolve(dir, target.replace(/\$\{?PWD\}?/g, dir));
}

function classifyScript(script: string, ctx: WatchContext, start: string): Category | null {
  const found: (Category | null)[] = [];
  let dir = start;
  for (const { words, redirects, heredocs } of parse(script)) {
    const [program, args] = unwrap(words);
    if ([...words, ...redirects].some((word) => isProtected(word, dir, ctx.cwd))) found.push("irreversible");
    // Удаление или перенос папки над /opt/deputy задевает и его.
    if (["rm", "mv", "chmod", "chown"].includes(program) &&
        args.some((arg) => /^\/(opt(\/\*?)?|\*)?$/.test(posix.resolve(dir, arg)))) found.push("irreversible");
    if (removed(program, args, dir).some((target) => hitsTracked(target, ctx))) found.push("delete");
    found.push(inspect(words));

    if (/^(ba|z|da)?sh$/.test(program)) {
      const flag = args.findIndex((arg) => /^-[a-z]*c$/.test(arg));
      for (const inner of flag < 0 ? heredocs : [args[flag + 1] ?? ""]) found.push(classifyScript(inner, ctx, dir));
    } else if (program === "eval") found.push(classifyScript(args.join(" "), ctx, dir));
    else if (/^(python[\d.]*|node|ruby|perl)$/.test(program) &&
        heredocs.some((body) => PROTECTED.some((pattern) => pattern.test(body)))) found.push("irreversible");

    if (program === "cd") dir = posix.resolve(dir, positional(args)[0] ?? ".");
  }
  return strictest(found);
}

export const classify: Classify = ({ tool, input }, ctx) => {
  if (tool !== "Bash") return null; // правки файлов и вопросы — deputy-xpj.5
  const command = (input as { command?: unknown } | null)?.command;
  return typeof command === "string" ? classifyScript(command, ctx, ctx.cwd) : null;
};
