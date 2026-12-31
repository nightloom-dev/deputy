// Что считать решением (SPEC §6). Чистая функция: диск и git не читает, всё приходит в WatchContext.
// Разбор shell приблизительный: обход через скрипт ловит drift (ADR-0009).
import { posix } from "node:path";
import type { Category, Classify, WatchContext } from "../contract.ts";
import { AUTORUN, CODE, routeLines, TEST, withoutImports } from "./drift.ts";

/** От самой строгой категории к самой мягкой. */
const STRICTNESS: Category[] = ["irreversible", "delete", "schema", "service", "public_api", "dependency"];

function strictest(found: (Category | null)[]): Category | null {
  return STRICTNESS.find((category) => found.includes(category)) ?? null;
}

// --- разбор shell

type Command = {
  words: string[];
  quotedAt?: number; // номер первого слова из `words`, где были кавычки или `\`
  redirects: string[];
  outputs: string[]; // цели перенаправлений вывода, кроме `/dev/null` и дескрипторов
  arrays: Set<string>; // слова вида `x=( … )`: `"(x)"` и `\(x` после разбора выглядят так же, но это скаляры
  heredocs: string[]; // и here-string: всё, что уходит команде на вход
  substitutions: string[]; // `$( … )` и обратные кавычки: выполняются в папке своей команды
  patterns: string[]; // образцы веток у `case … in`: не команды, но пути в них тоже сверяются
  open: number; // сколько подоболочек открылось перед командой
  close: number; // и закрылось после неё
  definition: boolean; // перед командой стоит `имя()`: это тело функции
  coproc: boolean; // запущена через `coproc`: папку оболочки не меняет
  op: string; // разделитель после команды
};

function emptyCommand(): Command {
  return { words: [], redirects: [], outputs: [], arrays: new Set(), heredocs: [], substitutions: [], patterns: [], open: 0, close: 0, definition: false, coproc: false, op: "" };
}

const ANSI_ESCAPES: Record<string, string> = { n: "\n", t: "\t", "'": "'", '"': '"', "\\": "\\" };

/**
 * Строка `$'…'`, `$` — в `from`: раскрытый текст и индекс закрывающего апострофа (первого не экранированного).
 * `\x`, `\u` и восьмеричные остаются текстом (A-64). Внутри `"…"` это не кавычки — проверяет вызывающий.
 */
function ansiQuoted(script: string, from: number): { text: string; end: number } {
  let text = "";
  let i = from + 2;
  for (; i < script.length && script[i] !== "'"; i++) {
    if (script[i] !== "\\") {
      text += script[i];
      continue;
    }
    const next = script.charAt(++i);
    text += ANSI_ESCAPES[next] ?? `\\${next}`;
  }
  return { text, end: i };
}

/** Конец `$( … )`: индекс парной скобки с учётом кавычек и вложенности. */
function closing(script: string, from: number): number {
  let depth = 1;
  let quote = "";
  for (let i = from; i < script.length; i++) {
    const char = script[i];
    if (char === "\\" && quote !== "'") i++;
    else if (quote) {
      if (char === quote) quote = "";
    } else if (char === "$" && script[i + 1] === "$") i++; // `$$'…'` — это PID и обычная строка
    else if (char === "$" && script[i + 1] === "'") i = ansiQuoted(script, i).end;
    else if (char === "'" || char === '"') quote = char;
    else if (char === "(") depth++;
    else if (char === ")" && --depth === 0) return i;
  }
  return script.length;
}

/** Конец `$( … )` с `case` внутри: `)` образца не в счёт — идём дальше, пока `case` не закрыт `esac`. */
function substitutionEnd(script: string, from: number): number {
  let end = closing(script, from);
  while (end < script.length) {
    const text = script.slice(from, end);
    const cases: Command[] = [];
    if (/\bcase\b/.test(text)) parse(text, cases);
    if (!cases.length) break;
    end = closing(script, end + 1);
  }
  return end;
}

/** `$( … )` в теле heredoc без кавычек у разделителя тоже выполняется. */
function substitutionsIn(text: string): string[] {
  return [...text.matchAll(/\$\(/g)].map(({ index }) => text.slice(index + 2, substitutionEnd(text, index + 2)));
}

/** То же и в обратных кавычках — в тексте, который сам командой не станет. */
function allSubstitutionsIn(text: string): string[] {
  return [...substitutionsIn(text), ...[...text.matchAll(/`([^`]*)`/g)].map((found) => found[1]!)];
}

/** Делит по `&&`, `||`, `;`, `|`, `&`, переводам строк и скобкам; кавычки не режет. В `cases` — незакрытые `case`. */
function parse(script: string, cases: Command[] = []): Command[] {
  const commands: Command[] = [];
  const pending: { end: string; literal: boolean; into: Command }[] = [];
  let command = emptyCommand();
  let word: string | null = null;
  let literal = false; // в слове были кавычки или `\`
  let target: "words" | "redirects" | "heredocs" | "delimiter" = "words";
  let quote = "";
  let operator = ""; // перенаправление, чью цель сейчас читаем
  let branch = false; // дальше образец ветки или `esac`
  let test = false; // внутри `[[ … ]]`: `&&`, `||` и скобки в нём команд не делят
  let tested = false; // последнее слово — `]]`, закрывшее проверку

  const add = (text: string) => (word = (word ?? "") + text);
  /** Что подставить в слово на место `$( … )`; саму подстановку проверят отдельно. */
  const substitute = (inner: string) => {
    command.substitutions.push(inner);
    return /^\s*pwd(\s+-[LP])?\s*$/.test(inner) ? "${PWD}" : "$()";
  };
  /** После перенаправления bash не считает `[[` и `case` ключевыми словами. */
  const redirected = () =>
    command.redirects.length > 0 || command.heredocs.length > 0 || pending.some(({ into }) => into === command);
  const endWord = () => {
    if (word === null) return;
    if (target === "delimiter") pending.push({ end: word, literal, into: command });
    else {
      if (target === "words") {
        if (literal) command.quotedAt ??= command.words.length;
        else dropPrefix(command.words, word);
        if (tested && !literal && atKeyword([word])) { // `[[ x ]] esac`: ключевое слово — уже другая команда
          const keyword = word;
          word = null;
          endCommand(";");
          word = keyword;
        }
        const first = !literal && atKeyword(command.words);
        if (word === "esac" && first) cases.pop();
        if (word === "coproc" && first) command.coproc = true;
        tested = test && word === "]]" && !literal;
        test = (test && !tested) || (word === "[[" && first && !redirected());
      }
      if (target === "redirects" && />/.test(operator) && word !== "/dev/null" &&
          !(operator === ">&" && /^(\d+|-)$/.test(word))) command.outputs.push(word);
      command[target].push(word);
    }
    const header = target === "words" && word === "in" && caseWords()?.length === 3;
    word = null;
    literal = false;
    target = "words";
    if (header) {
      cases.push(command);
      branch = true;
      endCommand("in");
    }
  };
  /** Слова текущей команды начиная с `case`: пока это заголовок `case слово in`. */
  const caseWords = () => {
    if (redirected()) return null; // `>x case a in`: не заголовок, следующие строки выполняются
    const skip = command.words[0] === "function" ? 2 : 0;
    const words = command.words.slice(skip);
    const from = words.findIndex((before) => !KEYWORDS.has(before));
    // `\case`, `'case'`, `\! case`: слово в кавычках не ключевое — ни `case`, ни то, что перед ним.
    if ((command.quotedAt ?? Infinity) <= skip + from) return null;
    return words[from] === "case" ? words.slice(from) : null;
  };
  const endCommand = (op: string) => {
    endWord();
    target = "words";
    if (!command.words.length && !command.redirects.length && !command.heredocs.length) {
      // `( … ) |`: конвейер идёт от всей подоболочки — от её последней команды, даже после `;`, `&` и новой строки.
      const last = commands.at(-1);
      if (op === "|" && last?.close) last.op = op;
      return;
    }
    commands.push(Object.assign(command, { op }));
    command = emptyCommand();
  };

  for (let i = 0; i < script.length; i++) {
    const char = script.charAt(i);
    const next = script.charAt(i + 1);
    // `)` образца ветки не закрывает подоболочку, `|` в нём — не конвейер.
    if (branch && !" \t\n#".includes(char) && !(char === "\\" && next === "\n")) {
      branch = false;
      const from = char === "(" ? i + 1 : i;
      const end = closing(script, from);
      if (end < script.length && !/^esac(?![^\s;&|()<>])/.test(script.slice(i))) {
        const text = script.slice(from, end);
        const header = cases.at(-1)!;
        header.patterns.push(...text.split("|").map((pattern) => pattern.replace(/\$(?=')|["'\\]/g, "").trim()));
        header.substitutions.push(...allSubstitutionsIn(text));
        i = end;
        continue;
      }
    }
    if (test && !quote && "&|();\n".includes(char)) {
      endWord();
      if (test) continue;
    }
    if (quote === "'") {
      if (char === "'") quote = "";
      else add(char);
    } else if (char === "\\" && (quote !== '"' || '$`"\\\n'.includes(next))) { // в `"…"` прочие `\` остаются
      if (next !== "\n") { // перенос строки bash убирает: слово остаётся ключевым
        literal = true;
        add(next);
      }
      i++;
    } else if (char === "$" && next === "$") {
      add("$$"); // парой: в `$$'…'` апостроф открывает обычную строку
      i++;
    } else if (char === "$" && next === "'" && !quote) {
      const { text, end } = ansiQuoted(script, i);
      literal = true;
      add(text);
      i = end;
    } else if (char === "$" && next === "(") {
      const end = substitutionEnd(script, i + 2);
      add(substitute(script.slice(i + 2, end)));
      i = end;
    } else if (char === "`") {
      const end = script.indexOf("`", i + 1);
      add(substitute(script.slice(i + 1, end < 0 ? script.length : end)));
      i = end < 0 ? script.length : end;
    } else if (quote === '"') {
      if (char === '"') quote = "";
      else add(char);
    } else if (char === "'" || char === '"') {
      quote = char;
      literal = true;
      add("");
    } else if (char === " " || char === "\t") {
      endWord();
    } else if (char === "#" && word === null) {
      const end = script.indexOf("\n", i);
      i = (end < 0 ? script.length : end) - 1;
    } else if (char === "<" && next === "(") {
      endWord(); // `<( … )` — та же подстановка: вывод уходит своей команде
      const end = substitutionEnd(script, i + 2);
      add(substitute(script.slice(i + 2, end)));
      i = end;
    } else if (char === ">" || char === "<" || (char === "&" && next === ">")) {
      if (word !== null && /^\d+$/.test(word)) word = null; // номер потока в `2>`
      endWord();
      operator = /^(<<<|<<-?|&>>?|>>|>&|>\||<&|<>|>|<)/.exec(script.slice(i))?.[0] ?? char;
      if (operator === "<<<") target = "heredocs";
      else target = operator === "<<" || operator === "<<-" ? "delimiter" : "redirects";
      i += operator.length - 1;
    } else if (char === "\n") {
      endWord();
      // Тела heredoc начинаются со следующей строки — это данные, а не команды.
      for (const { end, literal: quoted, into } of pending.splice(0)) {
        const body: string[] = [];
        while (i < script.length) {
          const stop = script.indexOf("\n", i + 1);
          const line = script.slice(i + 1, stop < 0 ? script.length : stop);
          i = stop < 0 ? script.length : stop;
          if (line.trim() === end) break;
          body.push(line);
        }
        into.heredocs.push(body.join("\n"));
        if (!quoted) into.substitutions.push(...substitutionsIn(body.join("\n")));
      }
      // `case слово` и `in` могут стоять на разных строках.
      if (caseWords()?.length !== 2) endCommand(";");
    } else if (char === "(" && (word as string | null)?.endsWith("=")) {
      const end = closing(script, i + 1); // `x=( … )` — значение массива; `(` в слове отличает его от `x=$( … )`
      add(char + substitute(script.slice(i + 1, end)));
      command.arrays.add(word!);
      i = end;
    } else if (char === "(") {
      endWord();
      if (branch) { // `in(a)`: скобка открывает образец
        i--;
        continue;
      }
      if (next === "(" && command.words.at(-1) === "for") { // `for ((;;))`: `;;` здесь не конец ветки
        const end = closing(script, i + 1);
        command.substitutions.push(...allSubstitutionsIn(script.slice(i + 1, end)));
        endCommand(";");
        i = end;
        continue;
      }
      const empty = /^[ \t]*\)/.exec(script.slice(i + 1));
      const name = command.words.at(-1);
      endCommand(char);
      if (empty && name) { // `имя()` — определение функции
        command.definition = true;
        i += empty[0].length;
      } else command.open++;
    } else if (char === ")") {
      endCommand(char);
      const last = commands.at(-1);
      if (command.open) command.open--;
      else if (last) last.close++;
    } else if (cases.length && char === ";" && (next === ";" || next === "&")) {
      endCommand(";"); // `;;`, `;&`, `;;&` — конец ветки
      branch = true;
      i += script.charAt(i + 2) === "&" && next === ";" ? 2 : 1;
    } else if (";|&".includes(char)) {
      const double = char !== ";" && next === char;
      endCommand(double ? char + char : char);
      if (double || (char === "|" && next === "&")) i++;
    } else add(char);
  }
  endCommand("");
  return commands;
}

// --- программа и аргументы

const KEYWORDS = new Set(["{", "}", "!", "if", "then", "else", "elif", "do", "while", "until"]);
/** Составные команды: `cd` внутри них в конвейере, фоне и теле функции наружу не выходит. */
const OPENERS = new Set(["{", "if", "while", "until", "for", "select", "case"]);
const CLOSERS = new Set(["}", "fi", "done", "esac"]);

/** Дальше может стоять ключевое слово, и после закрытой составной команды тоже: `fi esac`. */
function atKeyword(words: string[]): boolean {
  return words.every((word) => KEYWORDS.has(word) || CLOSERS.has(word));
}
/**
 * `time [-p]` и `coproc` перед ключевым словом и имя у `coproc` перед составной убираются: иначе `case`, `{`, `if` за
 * ними не увидеть. Перед простой командой они остаются — это обёртки.
 */
function dropPrefix(words: string[], next: string): void {
  const compound = OPENERS.has(next) || next === "[[";
  if (!compound && !KEYWORDS.has(next) && !CLOSERS.has(next) && next !== "time" && next !== "coproc") return;
  const from = words.findIndex((word) => !KEYWORDS.has(word));
  if (from < 0) return;
  const prefix = words.slice(from).join(" ");
  if (/^(time( -p)?( --)?|coproc)$/.test(prefix) || (compound && /^coproc \S+$/.test(prefix))) words.splice(from);
}
/** Обёртки перед настоящей командой и их флаги со значением. */
const WRAPPERS: Record<string, string[]> = {
  sudo: ["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U", "-R", "-T", "--user", "--group", "--chdir", "--host",
    "--prompt", "--close-from", "--other-user", "--role", "--type",
    "--chroot", "--command-timeout"],
  env: ["-u", "-C", "-a", "--unset", "--chdir", "--argv0"], nohup: [], coproc: [], command: [], builtin: [], exec: ["-a"],
  time: ["-o", "-f", "--output", "--format"], stdbuf: ["-i", "-o", "-e", "--input", "--output", "--error"],
  nice: ["-n", "--adjustment"], timeout: ["-s", "-k", "--signal", "--kill-after"], xargs: ["-I", "-n", "-P", "-L", "-d", "-E", "-a", "-s",
    "--arg-file", "--delimiter", "--max-args", "--max-procs", "--max-chars",
    "--process-slot-var"], // `--max-lines` берёт значение только через `=`
  npx: ["-p", "--package"], bunx: [],
};

/** Буквы, чьё значение бывает только слитным: остаток группы они забирают, а следующее слово — нет. */
const ATTACHED_ONLY: Record<string, string> = { xargs: "iel" };

/**
 * Слитная группа обёртки со значением следующим словом (`-Eu root`, `-0n 1`): первый в ней флаг, берущий
 * значение, стоит последним. Иначе остаток группы — уже его значение.
 */
function endsWithFlag(group: string, withValue: string[], attachedOnly: string): boolean {
  if (!/^-[^-]/.test(group)) return false;
  const letters = [...group.slice(1)];
  const at = letters.findIndex((letter) => withValue.includes(`-${letter}`) || attachedOnly.includes(letter));
  return at === letters.length - 1 && withValue.includes(`-${letters[at]}`);
}

/** Отбрасывает ведущие флаги вместе с их значениями; `attachedOnly` задан там, где флаги пишут слитно. */
function skipFlags(args: string[], withValue: string[], attachedOnly?: string): string[] {
  let i = 0;
  while (i < args.length && args[i]!.startsWith("-")) {
    const takesNext = withValue.includes(args[i]!) ||
      (attachedOnly !== undefined && endsWithFlag(args[i]!, withValue, attachedOnly));
    i += takesNext ? 2 : 1;
  }
  return args.slice(i);
}

/** Экранирования `env -S`, дающие управляющий символ внутри слова (слова он не делит). */
const ENV_ESCAPES: Record<string, string> = { f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };

/** Слова значения `env -S` по правилам GNU env, а не shell: `\_` делит слова, `\c` и `#` обрывают. */
function envWords(value: string): string[] {
  const words: string[] = [];
  let word: string | null = null;
  let quote = "";
  const add = (text: string) => (word = (word ?? "") + text);
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  for (let i = 0; i < value.length; i++) {
    const char = value.charAt(i);
    const next = value.charAt(i + 1);
    if (char === "\\" && (quote !== "'" || next === "'" || next === "\\")) {
      i++;
      if (next === "c" && !quote) break;
      if (next === "_" && !quote) endWord();
      else add(next === "_" ? " " : (ENV_ESCAPES[next] ?? next));
    } else if (quote) {
      if (char === quote) quote = "";
      else add(char);
    } else if (char === "'" || char === '"') {
      quote = char;
      add("");
    } else if (" \t\n\v\f\r".includes(char)) endWord();
    else if (char === "#" && word === null) break;
    else add(char);
  }
  endWord();
  return words;
}

/** `${X}` — кроме `HOME` и `PWD`: те остаются путями. */
const FOREIGN_VARIABLE = /\$\{(?!(?:HOME|PWD)\})[A-Za-z_]\w*\}/g;

/** Второе прочтение значения `env -S`: `seen` — в нём встретилась чужая переменная, `drop` — читаем без неё. */
const envReading = { drop: false, seen: false };

/** Флаг обёртки, чьё значение — следующее слово (`-u`, `-iC`). */
function takesNext(name: string, flag: string): boolean {
  return WRAPPERS[name]!.includes(flag) || endsWithFlag(flag, WRAPPERS[name]!, "");
}

/**
 * `env -S 'rm x'`: значение делится на слова и встаёт на место флага — дальше env читает их сам.
 * `null` — среди ведущих флагов env такого нет.
 */
function splitString(args: string[]): string[] | null {
  const rest = skipFlags(args, WRAPPERS.env!, "");
  for (let i = 0; i < args.length - rest.length; i++) {
    const found = /^(?:-[^-uCaS]*S|--s(?:p(?:l(?:i(?:t(?:-(?:s(?:t(?:r(?:i(?:ng?)?)?)?)?)?)?)?)?)?)?(?:=|$))(.*)$/s.exec(args[i]!);
    if (!found) {
      if (takesNext("env", args[i]!)) i++; // `-u -S`: это имя переменной, не флаг
      continue;
    }
    const value = found[1] || (args[i + 1] ?? "");
    const without = value.replace(FOREIGN_VARIABLE, "");
    envReading.seen ||= without !== value;
    return [...args.slice(0, i), ...envWords(envReading.drop ? without : value), ...args.slice(i + (found[1] ? 1 : 2))];
  }
  return null;
}

/** Флаг смены папки у обёртки: буква, кратчайшее сокращение `--chdir` и буквы, после которых в группе идёт уже значение. */
const CHDIR: Record<string, { letter: string; shortest: string; valued: string }> = {
  env: { letter: "C", shortest: "--c", valued: "uCaS" },
  sudo: { letter: "D", shortest: "--chd", valued: "ugCDhprtURT" }, // `--ch` — ещё и `--chroot`
};

/**
 * Пишет сокращённый `--chdir` среди ведущих флагов обёртки полностью: дальше его узнают как обычный.
 * Присваивания между флагами sudo убирает: после `VAR=value` он читает флаги дальше, а env — нет.
 */
function fullChdir(name: string, args: string[]): string[] {
  const result = [...args];
  for (let i = 0; i < result.length; i++) {
    if (name === "sudo" && WRAPPER_ASSIGNMENT.test(result[i]!)) {
      result.splice(i--, 1);
      continue;
    }
    if (!result[i]!.startsWith("-")) break;
    const [, flag, value] = /^([^=]*)(.*)$/s.exec(result[i]!)!;
    if (flag!.startsWith(CHDIR[name]!.shortest) && "--chdir".startsWith(flag!)) result[i] = `--chdir${value}`;
    if (takesNext(name, result[i]!)) i++;
  }
  return result;
}

/** Папка из `env -C`, `sudo -D` и `--chdir`, в том числе слитно (`-iC/opt`); повторный флаг перебивает прежний. */
function wrapperDirectory(name: string, flags: string[]): string[] {
  const { letter, valued } = CHDIR[name]!;
  const pattern = new RegExp(`^(?:--chdir(?:=|$)|-[^-${valued}]*${letter})(.*)$`, "s");
  let found: string | undefined;
  for (let i = 0; i < flags.length; i++) {
    const joined = pattern.exec(flags[i]!);
    if (joined) found = joined[1] || flags[++i];
    else if (takesNext(name, flags[i]!)) i++; // `-u -C`
  }
  return found === undefined ? [] : [found];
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

/** Присваивание переменной или элементу массива: `x=`, `x+=`, `a[0]=`. */
const ASSIGNMENT = /^(\w+)(\[.*\])?(\+?)=/;

/** Присваивание для `env` и `sudo`: им годится любое имя (`a.b=1`), лишь бы слово не было флагом. */
const WRAPPER_ASSIGNMENT = /^[^-].*=/s;

/** Имя программы, аргументы без присваиваний, ключевых слов и обёрток и папки, куда перед ней перешли обёртки. */
function unwrap(words: string[]): [string, string[], string[]] {
  let rest = words;
  const chdirs: string[] = [];
  for (;;) {
    const first = rest[0];
    if (first === undefined) return ["", [], chdirs];
    const name = posix.basename(first).replace(/(?<=.)@.*$/, ""); // `npx prisma@5`
    if (Object.hasOwn(CHDIR, name)) rest = [first, ...fullChdir(name, rest.slice(1))];
    const split = name === "env" ? splitString(rest.slice(1)) : null;
    if (split) rest = [first, ...split];
    else if (KEYWORDS.has(first) || ASSIGNMENT.test(first)) rest = rest.slice(1);
    else if (Object.hasOwn(WRAPPERS, name)) {
      const args = rest.slice(1);
      rest = skipFlags(args, WRAPPERS[name]!, ATTACHED_ONLY[name] ?? "");
      if (Object.hasOwn(CHDIR, name)) {
        chdirs.push(...wrapperDirectory(name, args.slice(0, args.length - rest.length)));
        while (WRAPPER_ASSIGNMENT.test(rest[0] ?? "")) rest = rest.slice(1);
      }
      if (name === "timeout") rest = rest.slice(1); // длительность
    } else if (/^python[\d.]*$/.test(name) && rest[1] === "-m") rest = rest.slice(2);
    else {
      const launched = launchedBy(name, rest.slice(1));
      if (!launched) return [name, rest.slice(1), chdirs];
      chdirs.push(...directoryFlags(name, rest.slice(1, rest.length - launched.length)));
      rest = launched;
    }
  }
}

/** Флаги `uv run` со значением отдельным словом (`uv run --help`), сверх глобальных. */
const UV_RUN_FLAGS = ["--extra", "--no-extra", "--group", "--no-group", "--only-group", "--no-editable-package",
  "--env-file", "-w", "--with", "--with-editable", "--with-requirements", "--package", "--python-platform", "--index",
  "--default-index", "-i", "--index-url", "--extra-index-url", "-f", "--find-links", "--index-strategy",
  "--keyring-provider", "-P", "--upgrade-package", "--upgrade-group", "--resolution", "--prerelease",
  "--fork-strategy", "--exclude-newer", "--exclude-newer-package", "--no-sources-package", "--reinstall-package",
  "--link-mode", "-C", "--config-setting", "--config-settings-package", "--no-build-isolation-package",
  "--no-build-package", "--no-binary-package", "--refresh-package"];

/** Команда внутри `bundle exec`, `uv run`, `poetry run`; перед подкомандой — глобальные флаги. */
function launchedBy(program: string, args: string[]): string[] | null {
  if (!["bundle", "poetry", "uv"].includes(program)) return null;
  const [sub, ...rest] = skipFlags(args, ownFlags(program));
  if (sub !== "exec" && sub !== "run") return null;
  return skipFlags(rest, valueFlags(program));
}

/** Флаги со значением после `run`: действуют и глобальные, у uv ещё свои. */
function valueFlags(program: string): string[] {
  return [...ownFlags(program), ...(program === "uv" ? UV_RUN_FLAGS : [])];
}

/** Папка из `uv --directory` и `poetry -C` по обе стороны от `run`; повторный флаг перебивает прежний. */
function directoryFlags(program: string, args: string[]): string[] {
  const names = program === "uv" ? ["--directory"] : program === "poetry" ? ["-C", "--directory"] : [];
  let found: string | undefined;
  // Здесь всё до запускаемой команды: флаги, их значения и само `run`.
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const joined = program === "poetry" ? /^(?:--directory=|-C=?)(.+)$/ : /^--directory=(.+)$/;
    if (names.includes(arg)) found = args[++i];
    else if (names.length && joined.test(arg)) found = joined.exec(arg)![1];
    else if (valueFlags(program).includes(arg)) i++;
  }
  return found === undefined ? [] : [found];
}

// --- защищённые пути (INV-18)

const PROTECTED = [
  /\/opt\/deputy(?![\w-])/,
  /(^|[^\w.-])\.claude(\.json)?(?![\w-])/, // настройки Claude: .claude/, ~/.claude.json
  /\/etc\/claude-code(?![\w-])/,
  /CLAUDE_CONFIG_DIR/,
];

/** Те же места по сегментам — для сверки с glob; `null` — любой сегмент, `~` — домашняя папка. */
const PROTECTED_SEGMENTS = [
  ["opt", "deputy"], ["etc", "claude-code"],
  ...[".claude", ".claude.json"].flatMap((name) => [["~", name], ["root", name], ["home", null, name]]),
];
/** Папки, чьё удаление задевает защищённое: корень, /opt и домашняя; `contents` — «всё внутри». */
const ABOVE_PROTECTED = {
  opt: { folders: [[], ["opt"]], contents: /^\*{1,2}$/ },
  home: { folders: [["~"], ["root"], ["home"], ["home", null]], contents: /^\.?\*{1,2}$/ },
};

/**
 * Прячет в известном пути то, что `parse`, `braces` и `isProtected` прочли бы как написанное Claude: пробелы, кавычки,
 * операторы, `{a,b}`, `=`. Обратно — `unmasked`.
 */
function masked(path: string): string {
  return path.replace(/[ \t\r\n"'`\\$;&|<>()#{},=]/g, (char) => String.fromCharCode(0xe000 + char.charCodeAt(0)));
}

function unmasked(text: string): string {
  return text.replace(/[\ue000-\ue07f]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xe000));
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Слово-путь: `~` и `$HOME` — условная папка `/~`, `$PWD` — текущая. */
function resolveTarget(dir: string, target: string): string {
  const expanded = target.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, "/~").replace(/\$\{?PWD\}?/g, dir);
  return posix.resolve(dir, unmasked(expanded));
}

/** Может ли glob раскрыться в защищённый путь или в то, что внутри него. */
function globHits(path: string, protectedPath: (string | null)[]): boolean {
  const segments = path.split("/").filter(Boolean);
  return protectedPath.every((name, i) => {
    const segment = segments[i];
    if (segment === undefined) return false;
    if (name === null || segment === name) return true;
    // Скрытое имя glob находит, только если начат с точки; голое `.*` — скорее регулярное выражение.
    // `.[!.]*` — обычный способ назвать все скрытые имена.
    if (name.startsWith(".") && !(segment.startsWith(".") && /[\w-]|^\.\[[!^]\.\]/.test(segment))) return false;
    return /[*?[]/.test(segment) && globToRegExp(segment).test(name);
  });
}

/**
 * Текст без папки проекта внутри .claude/worktrees: сама она защищённой не считается. Папка — только `root` и `root/…`
 * (или перед закрывающей кавычкой): соседи `root b`, `root+1` остаются как есть.
 */
function withoutProject(text: string, root: string): string {
  // Проект — сами настройки: абсолютный путь к ним остаётся защищённым. Вне .claude вырезать нечего и нельзя (/opt).
  if (!root.includes("/.claude/") || root.endsWith("/.claude")) return text;
  return text.replace(new RegExp(`(?<![\\w.-])${escaped(root)}(?=$|/|["'](?:$|[\\s;&|)/]))`, "g"), ".");
}

/** Попадает ли абсолютный путь или glob в защищённое место. */
function atProtected(path: string, root: string): boolean {
  // Путь внутри проекта берётся от корня: сам проект может лежать внутри .claude/worktrees.
  const inside = path === root || path.startsWith(`${root}/`);
  // Вне проекта оказывается и слово-скрипт `rm $PWD/x` целиком: путь проекта внутри него тоже не в счёт.
  const local = inside ? path.slice(root.length + 1) : withoutProject(path, root);
  const places = inside ? [[".claude"]] : PROTECTED_SEGMENTS;
  return PROTECTED.some((pattern) => pattern.test(local)) || places.some((place) => globHits(local, place));
}

function isProtected(word: string, dir: string, root: string): boolean {
  // В строке node, perl и других `\/` — тот же `/`.
  if (word.includes("\\/") && isProtected(word.replaceAll("\\/", "/"), dir, root)) return true;
  const written = (text: string) => withoutProject(unmasked(text), root);
  const value = word.replaceAll(root, masked(root));
  return braces(value.slice(value.indexOf("=") + 1), root).some((variant) =>
    PROTECTED.some((pattern) => pattern.test(written(word)) || pattern.test(written(variant))) ||
    atProtected(resolveTarget(dir, variant), root));
}

// --- чтение .claude самого проекта (ADR-0031)

/** Только эти программы и инструменты читают: всё, что может и писать (sed, tee, sort -o, git), сюда не входит. */
const READERS = /^(ls|cat|head|tail|wc|stat|grep|rg)$/;
const READING_TOOLS = ["Read", "Glob", "Grep"];

/** Второе прочтение для `onlyReads`: читателям можно любой защищённый путь, а не только `.claude` проекта. */
const anyReading = { on: false };

/** Читатель без обёрток, присваиваний и пути к программе; `rg --pre` запускает чужую команду. */
function reads(words: string[]): boolean {
  return READERS.test(words[0] ?? "") && !words.some((word) => /^--(pre|hostname-bin)(=|$)/.test(word));
}

/** Весь конвейер от команды `from` — читатели: имя из `.claude` не уходит в `xargs rm`. */
function readingPipeline(commands: Command[], from: number): boolean {
  for (let i = from; i < commands.length; i++) {
    if (!reads(commands[i]!.words)) return false;
    if (commands[i]!.op !== "|") break;
  }
  return true;
}

/** Слово защищено только тем, что называет `.claude` внутри проекта. Сомнение — нет. */
function ownClaude(word: string, dir: string, root: string): boolean {
  // Домашняя папка или выше: `.claude` в ней — личные настройки.
  if (isAbove(root, ABOVE_PROTECTED.opt) || isAbove(root, ABOVE_PROTECTED.home) || root.endsWith("/.claude")) return false;
  // `~` — домашняя папка, в которой лежит проект.
  const home = /^\/(home\/[^/]+|root)(?=\/)/.exec(root)?.[0] ?? "/~";
  const rest = word.split(root).map((part) => part.replace(/(^|[/=])\.claude(?=\/|$)/g, "$1_claude")).join(root);
  if (isProtected(rest, dir, root)) return false;
  const value = word.replaceAll(root, masked(root));
  return braces(value.slice(value.indexOf("=") + 1), root).every((variant) => {
    // Значение, слитое с коротким флагом (`-f/путь`), и `~user`, `~-`, `~+` — не имя папки в проекте.
    if (/^-[^-]/.test(word) || /^(-|~(?!\/|$))/.test(variant)) return false;
    // Чужая переменная и скрытое имя по glob (`.*` берёт и `..`) могут увести куда угодно.
    if (/\$(?!\{?(HOME|PWD)\b)|`/.test(variant) || variant.split("/").some((part) => /^\..*[*?[]/.test(part))) return false;
    const path = resolveTarget(dir, variant).replace(/^\/~(?=\/|$)/, home);
    return path === root || path.startsWith(`${root}/`);
  });
}

/** Удаляют файл; вторые ещё и уносят его или отбирают доступ (важно над защищённым). */
const REMOVERS = ["rm", "shred", "unlink"];
const CHANGERS = [...REMOVERS, "mv", "chmod", "chown"];
const SHELL = /^(ba|z|da)?sh$/;
/** `{}` или переменная, через которую команда получает найденное; `$HOME` и `$PWD` — известные папки. */
const PLACEHOLDER = /\{\}|\$(?!\{?(HOME|PWD)\b)/;

/** Вызов `find` и папка, откуда он запущен. */
type Search = { args: string[]; dir: string };

/** Текст после `-c` у оболочки; `--` и `-` перед ним только закрывают флаги. */
function inlineScript(args: string[]): string | null {
  const flag = args.findIndex((arg) => /^-[a-z]*c$/.test(arg));
  if (flag < 0) return null;
  const at = args[flag + 1] === "--" || args[flag + 1] === "-" ? flag + 2 : flag + 1;
  return args[at] ?? "";
}

/** Кому команда отдаёт найденное: сама или те, что внутри `sh -c` берут его из параметров. */
function applied(words: string[]): string[] {
  const [program, args] = unwrap(words);
  const script = SHELL.test(program) ? inlineScript(args) : null;
  if (script === null) return [program];
  return parse(script)
    .filter((command) => command.words.some((word) => PLACEHOLDER.test(word)))
    .flatMap((command) => applied(command.words));
}

const EXEC = /^-(exec|execdir|ok|okdir)$/;

/** Команды, которые `find` запускает через `-exec` и похожие: до `;` или `{} +`. */
function execs(args: string[]): string[][] {
  return args.flatMap((arg, i) => {
    if (!EXEC.test(arg)) return [];
    const rest = args.slice(i + 1);
    const end = rest.findIndex((word, j) => word === ";" || (word === "+" && rest[j - 1] === "{}"));
    return [end < 0 ? rest : rest.slice(0, end)];
  });
}

/** Делает ли `find` с найденным одно из `programs`: `-delete` или `-exec` с любой обёрткой. */
function findRuns(args: string[], programs: string[]): boolean {
  return args.includes("-delete") ||
    args.some((arg, i) => EXEC.test(arg) &&
      applied(args.slice(i + 1)).some((program) => programs.includes(program)));
}

/** Стартовые папки `find`. */
function findStarts(args: string[]): string[] {
  let from = 0; // `find -L ~`: общие флаги стоят перед папками
  while (/^(--|-[HLP]|-O\d*|-D)$/.test(args[from] ?? "")) from += args[from] === "-D" ? 2 : 1;
  const rest = args.slice(from);
  const first = rest.findIndex((arg) => /^[-(!]/.test(arg));
  const starts = first < 0 ? rest : rest.slice(0, first);
  return starts.length ? starts : ["."];
}

/** Путь — сама такая папка или всё внутри неё; glob в её имени тоже считается: `/op[t]`. */
function isAbove(path: string, { folders, contents }: { folders: (string | null)[][]; contents: RegExp }): boolean {
  const segments = path.split("/").filter(Boolean);
  return folders.some((folder) => {
    const rest = segments.slice(folder.length);
    return globHits(path, folder) && rest.length <= 1 && rest.every((segment) => contents.test(segment));
  });
}

/** `rm`, `mv`, `chmod`, `chown` и такой же `find` над папкой, внутри которой лежит защищённое. */
function hitsAbove(program: string, args: string[], dir: string, root: string): boolean {
  if (!["rm", "mv", "chmod", "chown", "find"].includes(program)) return false;
  if (program === "find" && !findRuns(args, CHANGERS)) return false;
  const targets = program === "find" ? findStarts(args) : positional(args);
  const paths = targets.flatMap((target) => braces(target, root)).map((target) => resolveTarget(dir, target));
  const sources = program === "mv" ? paths.slice(0, -1) : paths; // перенос *в* домашнюю папку безопасен
  return paths.some((path) => isAbove(path, ABOVE_PROTECTED.opt)) ||
    sources.some((path) => isAbove(path, ABOVE_PROTECTED.home));
}

// --- удаление

const DISPOSABLE = /(^|\/)(node_modules|dist)(\/|$)/;

/** Раскрывает `{a,b}` только в написанном Claude: папку проекта `root` — не трогает. */
function braces(path: string, root: string): string[] {
  return expandBraces(path.replaceAll(root, masked(root)));
}

function expandBraces(path: string): string[] {
  const match = /\{([^{}]*,[^{}]*)\}/.exec(path);
  if (!match) return [path];
  const [head, tail] = [path.slice(0, match.index), path.slice(match.index + match[0].length)];
  return match[1]!.split(",").flatMap((part) => expandBraces(head + part + tail));
}

/** `[…]` в glob — класс символов, а в имени из кавычек — сам текст со скобками: ловим оба. */
function bracket(token: string): string {
  const literal = escaped(token);
  const negated = /^\[[!^]/.test(token);
  const body = token.slice(negated ? 2 : 1, -1);
  if (body.includes("[:")) return `(?:${literal}|[^/])`; // `[[:alpha:]]` — берём любой символ
  const set = `[${negated ? "^/" : ""}${body.replace(/[[\]\\^]/g, "\\$&")}]`;
  try {
    new RegExp(set);
  } catch {
    return literal; // `[z-a]` — не класс
  }
  return `(?:${literal}|${set})`;
}

function globToRegExp(glob: string): RegExp {
  const tokens = /\*\*|\*|\?|\[[!^]?\]?(?:\[:[a-z]+:\]|[^\]/])*\]|[.+^${}()|[\]\\]/g;
  const source = glob.replace(tokens, (token) => {
    if (token === "**") return ".*";
    if (token === "*") return "[^/]*";
    if (token === "?") return "[^/]";
    return token.length > 1 ? bracket(token) : `\\${token}`;
  });
  return new RegExp(`^${source}(/|$)`);
}

/** Задевает ли цель `rm` хоть один файл под git, кроме node_modules и dist. */
function hitsTracked(target: string, ctx: WatchContext): boolean {
  const relative = posix.relative(ctx.cwd, target);
  // Сам корень или папка выше него — под удар попадает всё.
  const everything = relative === "" || /^\.\.(\/\.\.)*$/.test(relative);
  const pattern = globToRegExp(relative);
  return [...ctx.tracked].some((file) => !DISPOSABLE.test(file) && (everything || pattern.test(file)));
}

// --- таблица SPEC §6

const NODE_FLAGS: Record<string, string[]> = {
  npm: ["--prefix", "-C", "-w", "--workspace", "--registry", "--omit", "--include", "--cache", "--tag", "--loglevel",
    "--userconfig", "--install-strategy", "--save-prefix", "--before", "--os", "--cpu", "--libc", "--script-shell",
    "--fetch-retries", "--fetch-timeout", "--maxsockets", "--location"],
  pnpm: ["--filter", "-F", "-C", "--dir", "--registry", "--loglevel", "--reporter", "--store-dir", "--config",
    "--virtual-store-dir", "--modules-dir", "--lockfile-dir", "--network-concurrency", "--child-concurrency"],
  yarn: ["--cwd", "--registry", "--cache-folder", "--modules-folder", "--network-timeout", "--network-concurrency",
    "--mutex"],
  bun: ["--cwd", "--registry", "--cache-dir", "--config", "--backend"],
};
const PIP_FLAGS = ["-r", "--requirement", "-c", "--constraint", "-e", "--editable", "-i", "--index-url",
  "--extra-index-url", "-t", "--target", "-f", "--find-links", "--prefix", "--root", "--python", "--progress-bar",
  "--log", "--cache-dir", "--timeout", "--retries", "--proxy", "--trusted-host", "--cert", "--client-cert",
  "--platform", "--python-version", "--abi", "--implementation", "--src", "--upgrade-strategy", "--no-binary",
  "--only-binary", "--report", "--exists-action", "-d", "--dest", "-C", "--config-settings", "--global-option",
  "--use-feature", "--use-deprecated", "--keyring-provider", "--root-user-action"];
const GIT_FLAGS = ["-C", "-c", "--git-dir", "--work-tree", "--namespace"];
const FLY_FLAGS = ["-a", "--app", "-c", "--config", "-t", "--access-token", "-r", "--region"];
const DOCKER_FLAGS = ["-c", "--context", "-H", "--host", "--config", "-l", "--log-level"];
const COMPOSE_FLAGS = ["-f", "--file", "-p", "--project-name", "--profile", "--env-file", "--project-directory"];
const APT_FLAGS = ["-o", "--option", "-c", "--config-file", "-t", "--target-release"];
const MIGRATION_FLAGS = ["-c", "--config", "--knexfile", "--cwd", "--env", "--schema", "--name", "-n", "-x", "-d",
  "--dataSource", "--url", "--database-url", "--database", "-database", "--source", "--path", "-path", "--dir",
  "-dir", "--migrations-dir", "--workdir", "--project"];
/** Флаги со значением у конкретной программы: у другой тот же флаг бывает булевым (`rake -s`). */
const OWN_FLAGS: Record<string, string[]> = {
  flask: ["-A", "--app", "-e", "--env-file"],
  dbmate: ["-u", "-e", "-s", "--env-file", "--schema-file", "--migrations-table"],
  "manage.py": ["--settings", "--pythonpath", "-v", "--verbosity"],
  cargo: ["-C", "-Z", "--config", "--color", "--manifest-path"],
  uv: ["-p", "--python", "--project", "--directory", "--config-file", "--cache-dir", "--color",
    "--allow-insecure-host", "--python-preference", "--preview-features"],
  poetry: ["-C", "--directory", "-P", "--project"],
  vercel: ["-t", "--token", "-S", "--scope", "-T", "--team", "-A", "--local-config", "-Q", "--global-config", "--cwd"],
  netlify: ["--auth", "--filter", "--http-proxy"],
};

function ownFlags(program: string): string[] {
  return Object.hasOwn(OWN_FLAGS, program) ? OWN_FLAGS[program]! : [];
}

const NODE_DEPENDENCY: Record<string, string[]> = {
  npm: ["i", "install", "add", "uninstall", "remove", "rm", "un"],
  pnpm: ["i", "install", "add", "remove", "rm", "uninstall"],
  yarn: ["add", "remove"],
  bun: ["i", "install", "add", "remove", "rm"],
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
  // Команда — в любом месте: значения флагов (`-j sql up`) стоят перед ней, а чтения у него нет.
  "node-pg-migrate": /(^| )(up|down|redo|create)( |$)/,
  flask: /^db (upgrade|downgrade|migrate|revision|stamp|merge)\b/,
  migrate: /\b(up|down|force|drop|goto|create)\b/,
};

function migration(program: string, args: string[]): Category | null {
  if (/^python[\d.]*$/.test(program)) [program = "", ...args] = [posix.basename(args[0] ?? ""), ...args.slice(1)];
  if (args.some((arg) => ["--plan", "--check", "--dry-run", "--help", "-h"].includes(arg))) return null;
  const pattern = Object.hasOwn(MIGRATIONS, program) ? MIGRATIONS[program]! : null;
  return pattern?.test(positional(args, [...MIGRATION_FLAGS, ...ownFlags(program)]).join(" ")) ? "schema" : null;
}

/** npm, pnpm, yarn, bun: зависимости, публикация, скрипты миграций и запуск бинарей. */
function nodeManager(program: string, args: string[]): Category | null {
  const flags = NODE_FLAGS[program]!;
  // `--fund false`: значение булева флага — не имя пакета.
  const [sub = "", ...rest] = positional(args, flags).filter((arg) => arg !== "true" && arg !== "false");
  const after = args.slice(args.indexOf(sub) + 1);
  if (sub === "publish") return "irreversible";
  if (program === "yarn" && sub === "global") return nodeManager(program, after);
  if (program === "yarn" && sub === "workspace") return nodeManager(program, after.slice(1));
  // Локальный путь (`.`, `./pkg`) — не имя пакета.
  if (NODE_DEPENDENCY[program]!.includes(sub)) return rest.some((name) => !/^[./]/.test(name)) ? "dependency" : null;
  if (sub === "exec" || sub === "dlx" || sub === "x") return inspect(skipFlags(after, []));
  if (sub === "run" || sub === "run-script") return scriptName(rest[0] ?? "");
  // `pnpm prisma …`, `yarn db:migrate` — бинарь или скрипт без `run`.
  return program === "npm" ? null : (scriptName(sub) ?? inspect([sub, ...after]));
}

function scriptName(name: string): Category | null {
  return /migrat/i.test(name) && !/status|list|check/i.test(name) ? "schema" : null;
}

// --- скрипты package.json

/** Команды самих pnpm и yarn: краткая форма с таким словом скрипт не запускает. */
const NOT_SCRIPTS = new Set(["run", "run-script", "exec", "dlx", "x", "publish", "global", "workspace"]);
const FOLDER_FLAG = /^(?:--prefix|--dir|--cwd|-C)(?:=(.*))?$/s;

/** Какой скрипт запускает команда, что ей дописано и какую папку назвали флагом. */
function scriptCall(program: string, args: string[]): { name: string; extra: string[]; folder?: string } | null {
  if (!Object.hasOwn(NODE_FLAGS, program)) return null;
  const [sub = "", second] = positional(args, NODE_FLAGS[program]!).filter((arg) => arg !== "true" && arg !== "false");
  let name: string | undefined;
  if (sub === "run" || sub === "run-script") name = second;
  else if (program === "npm") name = ["test", "t", "tst"].includes(sub) ? "test" : sub === "start" ? sub : undefined;
  else if (program === "pnpm" && sub === "t") name = "test";
  else if (program !== "bun" && !NOT_SCRIPTS.has(sub) && !NODE_DEPENDENCY[program]!.includes(sub)) name = sub;
  if (!name) return null;
  const dash = args.indexOf("--");
  let folder: string | undefined;
  for (let i = 0; i < (dash < 0 ? args.length : dash); i++) {
    const flag = FOLDER_FLAG.exec(args[i]!);
    if (flag) folder = flag[1] ?? args[++i];
  }
  // npm забирает себе только флаги: скрипту идут позиционные после имени и всё после `--`. Остальные отдают всё после имени.
  let extra = args.slice(args.indexOf(name) + 1);
  if (program === "npm") {
    const before = positional(dash < 0 ? args : args.slice(0, dash), NODE_FLAGS.npm)
      .filter((arg) => arg !== "true" && arg !== "false");
    const after = dash < 0 ? [] : args.slice(dash + 1);
    extra = [...before, ...after].slice(sub === "run" || sub === "run-script" ? 2 : 1);
  } else if (extra[0] === "--") extra = extra.slice(1);
  return { name, extra, folder };
}

/** Скрипты ближайшего `package.json` от `folder` вверх — так его ищут сами менеджеры. */
function packageScripts(folder: string, ctx: WatchContext): { folder: string; scripts: Record<string, unknown> } | null {
  for (;;) {
    // Не прочитать или не разобрать — решаем по самой команде: падение хука остановит ночь.
    try {
      const text = ctx.readFile(posix.join(folder, "package.json"));
      if (text !== null) {
        const json = Object(JSON.parse(text.replace(/^\uFEFF/, ""))) as Record<string, unknown>;
        return { folder, scripts: Object(json.scripts) as Record<string, unknown> };
      }
    } catch {
      return null;
    }
    if (folder === "/") return null;
    folder = posix.dirname(folder);
  }
}

/**
 * Скрипты одного прохода: `running` — открытые сейчас (защита от цикла), `done` — уже разобранные и их найденное
 * `find` (без повторов дерево вызовов не растёт вдвое на каждом уровне).
 */
const scriptRuns = { running: new Set<string>(), done: new Map<string, Search[]>() };

/** Тело скрипта вместе с `preX` и `postX` — обычная команда из папки `package.json`; `output` — что найдёт `find`. */
function classifyPackageScript(words: string[], ctx: WatchContext, dir: string, stdin: Search[],
  output: Search[]): Category | null {
  const [program, args] = unwrap(words);
  const call = scriptCall(program, args);
  if (!call) return null;
  const found = packageScripts(call.folder === undefined ? dir : resolveTarget(dir, call.folder), ctx);
  if (!found || !Object.hasOwn(found.scripts, call.name)) return null;
  const id = JSON.stringify([found.folder, call.name]);
  if (scriptRuns.running.has(id)) return null;
  const key = JSON.stringify([id, call.extra, stdin]);
  const known = scriptRuns.done.get(key);
  if (known) {
    output.push(...known);
    return null; // категория уже учтена там, где скрипт разбирали
  }
  const extra = call.extra.map((arg) => ` '${arg.replaceAll("'", `'\\''`)}'`).join("");
  const own: Search[] = [];
  scriptRuns.running.add(id);
  const categories = [`pre${call.name}`, call.name, `post${call.name}`].map((name) => {
    const body = Object.hasOwn(found.scripts, name) ? found.scripts[name] : undefined;
    if (typeof body !== "string") return null;
    return classifyScript(name === call.name ? body + extra : body, ctx, found.folder, own, new Map(), stdin);
  });
  scriptRuns.running.delete(id);
  scriptRuns.done.set(key, own);
  output.push(...own);
  return strictest(categories);
}

/** Pathspec на всё дерево: откат названных файлов — не решение, его требует `drift`. */
const WHOLE_TREE = [".", "./", ":/"];

/** `git rm` здесь не виден: его цели проверяет `removed`. */
function git(args: string[]): Category | null {
  const [sub, ...rest] = skipFlags(args, GIT_FLAGS);
  if (sub === "push") return "irreversible";
  return discards(sub, rest) ? "delete" : null;
}

/** Теряет ли команда git несохранённую работу или коммиты. */
function discards(sub: string | undefined, args: string[]): boolean {
  const has = (letter: string, long: string) =>
    args.some((arg) => arg === long || (/^-[^-]/.test(arg) && arg.includes(letter)));
  const wholeTree = () => args.some((arg) => WHOLE_TREE.includes(arg));
  switch (sub) {
    case "clean":
      return true;
    case "reset":
      return args.includes("--hard");
    case "checkout":
      return wholeTree();
    case "restore": // `--staged` без `--worktree` только убирает из индекса
      return wholeTree() && (!has("S", "--staged") || has("W", "--worktree"));
    case "branch":
      return has("D", "-D") || (has("d", "--delete") && has("f", "--force"));
    case "stash":
      return args[0] === "drop" || args[0] === "clear";
    default:
      return false;
  }
}

function docker(args: string[]): Category | null {
  const [first, second] = positional(args, DOCKER_FLAGS);
  if (first === "compose") return compose(args.slice(args.indexOf(first) + 1));
  const sub = first === "container" || first === "image" ? second : first;
  if (sub === "push") return "irreversible";
  return sub === "run" ? "service" : null;
}

function compose(args: string[]): Category | null {
  const [sub] = positional(args, COMPOSE_FLAGS);
  if (sub === "push") return "irreversible";
  return sub === "run" ? "service" : null;
}

// --- необратимое снаружи (A-66)

/**
 * Флаги вместе со значениями и остальные слова. `short` — буквы, берущие значение (`-XPOST`, `-sX POST`),
 * `long` — такие же длинные флаги; `--x=y` значение несёт всегда.
 */
function options(args: string[], short: string, long: string[]): { flags: [string, string][]; rest: string[] } {
  const flags: [string, string][] = [];
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.startsWith("--")) {
      const [, name = "", value] = /^([^=]*)(?:=(.*))?$/s.exec(arg)!;
      flags.push([name, value ?? (long.includes(name) ? args[++i] ?? "" : "")]);
    } else if (/^-./.test(arg)) {
      for (let j = 1; j < arg.length; j++) {
        const takes = short.includes(arg[j]!);
        flags.push([`-${arg[j]}`, takes ? arg.slice(j + 1) || (args[++i] ?? "") : ""]);
        if (takes) break;
      }
    } else rest.push(arg);
  }
  return { flags, rest };
}

/** Последнее значение флага: повторный перебивает прежний. */
function lastValue(flags: [string, string][], names: string[]): string | undefined {
  return flags.findLast(([name]) => names.includes(name))?.[1];
}

const GH_BODY = ["-f", "-F", "--field", "--raw-field", "--input"];

function gh(args: string[]): Category | null {
  const [group, ...tail] = skipFlags(args, ["-R", "--repo"]);
  const [sub] = positional(tail, ["-R", "--repo"]);
  const writes = (read: string[]) => (sub !== undefined && !read.includes(sub) ? "irreversible" : null);
  switch (group) {
    case "pr":
    case "release":
      return "irreversible";
    case "repo":
      return writes(["view", "list", "clone"]);
    case "issue":
      return writes(["view", "list", "status"]);
    case "workflow":
      return sub === "run" ? "irreversible" : null;
    case "secret":
      return sub === "set" || sub === "delete" || sub === "remove" ? "irreversible" : null;
    case "api": {
      const { flags } = options(tail, "XfFHqtp",
        ["--method", "--field", "--raw-field", "--input", "--header", "--jq", "--template", "--preview", "--hostname",
          "--cache"]);
      const method = lastValue(flags, ["-X", "--method"]) ?? (flags.some(([name]) => GH_BODY.includes(name)) ? "POST" : "GET");
      return method.toUpperCase() === "GET" ? null : "irreversible";
    }
    default:
      return null;
  }
}

function fly(args: string[]): Category | null {
  const words = positional(args, FLY_FLAGS);
  const [first, second = ""] = words;
  // `destroy` — сама команда или подкоманда: `apps destroy`, `sprites -o org destroy`.
  const irreversible = first === "deploy" || words.slice(0, 3).includes("destroy") ||
    (first === "secrets" && ["set", "unset", "import"].includes(second));
  return irreversible ? "irreversible" : null;
}

const KUBECTL_FLAGS = ["-n", "--namespace", "--context", "--kubeconfig", "--cluster", "--user", "-s", "--server",
  "--token", "--as"];
const HELM_FLAGS = ["-n", "--namespace", "--kube-context", "--kubeconfig"];
const AWS_FLAGS = ["--profile", "--region", "--output", "--endpoint-url", "--query", "--ca-bundle", "--color"];
const REDIS_FLAGS = ["-h", "-p", "-a", "-n", "-u", "-s", "--user", "--pass"];

function kubectl(args: string[]): Category | null {
  const [sub = "", second = ""] = positional(args, KUBECTL_FLAGS);
  const irreversible = ["apply", "create", "delete", "replace", "patch", "scale"].includes(sub) ||
    (sub === "rollout" && (second === "restart" || second === "undo"));
  return irreversible ? "irreversible" : null;
}

function aws(args: string[]): Category | null {
  const [service, operation = ""] = positional(args, AWS_FLAGS);
  const irreversible = /^(delete|terminate)-/.test(operation) || (service === "s3" &&
    (["rm", "rb", "mv"].includes(operation) || (operation === "sync" && args.includes("--delete"))));
  return irreversible ? "irreversible" : null;
}

const SQL_CLIENT = /^(psql|mysql|sqlite3)$/;
/** Строки и комментарии SQL: слова в них — данные. */
const SQL_NOISE = /'(?:[^']|'')*'|"[^"]*"|--[^\n]*|\/\*[\s\S]*?\*\//g;

// Временная схема, созданная этим же скриптом: её удаление — не решение. Базы — отдельное правило (`databaseOf`).

/** `$$`, `killcheck` или слово, не склеенное с буквами (`tmp1` — да, `checkout` — нет): такую потерять не жалко. */
const TEMPORARY = /\$\$|(?<![a-z])(smoke|scratch|tmp|temp|e2e|check|killcheck)(?![a-z])/i;
/** Имя буквой, в нём можно `$$`; другие переменные и `$( … )` не годятся. */
const isTemporary = (name: string) => /^(\w|\$\$)+$/.test(name) && TEMPORARY.test(name);
const SCHEMA_NAME = String.raw`(?:(?:\w|\$\$)+|\$[A-Za-z_]\w*)`;
const CREATE_SCHEMA = new RegExp(String.raw`^\s*create\s+schema\s+(${SCHEMA_NAME})(?=\s|$)`, "i");
const DROP_SCHEMA = new RegExp(String.raw`^\s*drop\s+schema\s+(?:if\s+exists\s+)?` +
  String.raw`(${SCHEMA_NAME}(?:\s*,\s*${SCHEMA_NAME})*)(?:\s+(?:cascade|restrict))?\s*$`, "i");

/**
 * `variables` — те, что называют временную схему; `created` — сервер и имя, как написаны в `create schema`;
 * `server` — куда подключается разбираемая команда.
 */
type Schemas = { variables: Set<string>; created: Set<string>; server: string };

/**
 * Адрес и база `psql`, как написаны в команде.
 * ponytail: смена значения переменной и `\\c` внутри SQL не видны (A-64).
 */
function psqlServer(args: string[]): string {
  const named = [["-h", "--host"], ["-p", "--port"], ["-U", "--username"], ["-d", "--dbname"]];
  const { flags, rest } = options(args, "cdfhpUvoLFPRT", [...named.map(([, long]) => long!), "--command",
    "--file", "--set", "--variable", "--output", "--log-file", "--field-separator", "--record-separator",
    "--table-attr", "--pset"]);
  return JSON.stringify([named.map((names) => lastValue(flags, names)), rest]);
}

/** Переменные, записанные в скрипте ровно один раз, отдельным присваиванием и временным именем. */
function temporaryVariables(commands: Command[]): Set<string> {
  const writes = new Map<string, boolean[]>();
  const write = (name: string, fits: boolean) => writes.set(name, [...(writes.get(name) ?? []), fits]);
  for (const command of commands) {
    const code = codeOf(command);
    const [program, args] = unwrap(code);
    // `S=x команда` переменную для слов самой команды не задаёт.
    const standalone = /^(|export|local|declare|typeset|readonly)$/.test(program);
    for (const word of code) {
      const [match = "", name, index, append] = ASSIGNMENT.exec(word) ?? [];
      if (name) write(name, standalone && !index && !append && isTemporary(word.slice(match.length)));
    }
    for (const target of filled(program, args)) write(target.split("[")[0]!, false);
  }
  return new Set([...writes].filter(([, fits]) => fits.length === 1 && fits[0]).map(([name]) => name));
}

/** Создание временной схемы запоминает; true — выражение удаляет только созданные так. */
function dropsOwnSchema(statement: string, { variables, created, server }: Schemas): boolean {
  const text = statement.replace(/\$\{([A-Za-z_]\w*)\}/g, "$$$1");
  const name = CREATE_SCHEMA.exec(text)?.[1];
  if (name && (/^\$(?!\$)/.test(name) ? variables.has(name.slice(1)) : isTemporary(name))) created.add(server + name);
  return DROP_SCHEMA.exec(text)?.[1]!.split(",").every((dropped) => created.has(server + dropped.trim())) ?? false;
}

/** `DROP`, `TRUNCATE` и `DELETE` без `WHERE` в тексте, который уходит клиенту базы. */
function destructiveSql(texts: string[], schemas?: Schemas): Category | null {
  const found = texts.some((text) =>
    text.replace(/^(-[ce]|--command=|--execute=)/, "").replace(SQL_NOISE, " ").split(";").some((statement) =>
      !(schemas && dropsOwnSchema(statement, schemas)) &&
      (/\b(drop|truncate(?!\s*\())\b/i.test(statement) ||
        (/\bdelete\b[\s\S]*\bfrom\b/i.test(statement) && !/\bwhere\b/i.test(statement)))));
  return found ? "irreversible" : null;
}

const CURL_SHORT = "XdFTHouAbcemwxKErDUyYzCPQt";
const CURL_BODY = /^(-[dFT]|--data(-[a-z]+)?|--json|--form(-string)?|--upload-file)$/;
const CURL_LONG = ["--request", "--data", "--data-raw", "--data-binary", "--data-ascii", "--data-urlencode", "--json",
  "--form", "--form-string", "--upload-file", "--header", "--output", "--user", "--user-agent", "--cookie",
  "--cookie-jar", "--referer", "--max-time", "--connect-timeout", "--write-out", "--proxy", "--config", "--cert",
  "--key", "--cacert", "--range", "--retry", "--retry-delay", "--retry-max-time", "--max-redirs", "--resolve",
  "--connect-to", "--dump-header", "--proxy-user", "--oauth2-bearer", "--aws-sigv4", "--unix-socket", "--url"];
const WGET_LONG = ["--method", "--post-data", "--post-file", "--body-data", "--body-file", "--header", "--user",
  "--password", "--output-document", "--output-file", "--directory-prefix", "--user-agent", "--timeout", "--tries"];
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"];

/** Адрес снаружи машины. Хост из переменной не виден — записанный пробел A-66. */
function isExternal(url: string): boolean {
  if (/^[/.@]|\s/.test(url)) return false; // путь или значение незнакомого флага
  const authority = url.replace(/^[a-z][\w+.-]*:\/\//i, "").split(/[/?#]/)[0]!.replace(/^.*@/, "");
  const host = /^(\[[^\]]*\]|[^:]*)/.exec(authority)![0].toLowerCase();
  if (host.includes("$") || LOCAL_HOSTS.includes(host)) return false;
  return url.includes("://") || /[.[]/.test(host);
}

function curl(args: string[]): Category | null {
  const { flags, rest } = options(args, CURL_SHORT, CURL_LONG);
  const given = (names: string[]) => flags.some(([name]) => names.includes(name));
  const method = lastValue(flags, ["-X", "--request"])?.toUpperCase();
  // `-G` переносит `-d` в адрес: это чтение.
  const body = !given(["-G", "--get"]) && flags.some(([name]) => CURL_BODY.test(name));
  const writes = body || (method !== undefined && method !== "GET" && method !== "HEAD");
  const urls = [...rest, ...flags.filter(([name]) => name === "--url").map(([, value]) => value)];
  return writes && urls.some(isExternal) ? "irreversible" : null;
}

function wget(args: string[]): Category | null {
  const { flags, rest } = options(args, "OoPUTt", WGET_LONG);
  const method = lastValue(flags, ["--method"])?.toUpperCase();
  const writes = flags.some(([name]) => name === "--post-data" || name === "--post-file") ||
    (method !== undefined && method !== "GET" && method !== "HEAD");
  return writes && rest.some(isExternal) ? "irreversible" : null;
}

const SSH_FLAGS = ["-B", "-b", "-c", "-D", "-E", "-e", "-F", "-I", "-i", "-J", "-L", "-l", "-m", "-O", "-o", "-p",
  "-Q", "-R", "-S", "-W", "-w"];
const SCP_FLAGS = ["-c", "-D", "-F", "-i", "-J", "-l", "-o", "-P", "-S", "-X"];
const RSYNC_FLAGS = ["-e", "--rsh", "--exclude", "--include", "--exclude-from", "--include-from", "--filter", "-f",
  "--chmod", "--chown", "--rsync-path", "--port", "--password-file", "--log-file", "--backup-dir", "--timeout",
  "--bwlimit", "--max-size", "--min-size", "--files-from", "--temp-dir", "-T"];

/** `scp` и `rsync` пишут на чужой хост: приёмник — `хост:путь`. */
function copiesAway(args: string[], withValue: string[]): Category | null {
  const paths = positional(args, withValue);
  return paths.length > 1 && /^[^/]*:/.test(paths.at(-1)!) ? "irreversible" : null;
}

// --- своё и чужое: установка вне проекта и временная база

/** Флаги, называющие папку установки: у другого менеджера тот же флаг ничего не меняет. */
const INSTALL_FOLDER: Record<string, string[]> = {
  npm: ["--prefix", "-C"], pnpm: ["--dir", "-C", "--prefix"], yarn: ["--cwd"], bun: ["--cwd"],
};

/** Папка, названная буквально; `base` — достоверно известная папка оболочки, без неё годится только полный путь. */
function knownFolder(base: string | undefined, target: string): string | undefined {
  if (base === undefined && !/^(\/|(~|\$HOME|\$\{HOME\})(\/|$))/.test(target)) return undefined;
  const path = resolveTarget(base ?? "/", target);
  return /[$*?[{`~]/.test(path.replace(/^\/~(?=\/|$)/, "")) ? undefined : path;
}

/** Ставит ли менеджер пакеты в известную папку вне проекта. Папка выше проекта — не «вне»: модули в ней ему видны. */
function installsOutside(words: string[], shell: string | undefined, root: string): boolean {
  const [program, args, chdirs] = unwrap(words);
  if (!Object.hasOwn(INSTALL_FOLDER, program)) return false;
  const [sub = ""] = positional(args, NODE_FLAGS[program]!).filter((arg) => arg !== "true" && arg !== "false");
  if (!NODE_DEPENDENCY[program]!.includes(sub)) return false;
  if (words.some((word) => /^(-[a-z]*g|--global|--location|npm_config_)/i.test(word))) return false;
  const start = chdirs.reduce(knownFolder, shell);
  let folder = start;
  const end = args.indexOf("--");
  const own = end < 0 ? args : args.slice(0, end);
  for (let i = 0; i < own.length; i++) {
    const [flag = "", value] = own[i]!.split(/=(.*)/s);
    // npm и pnpm принимают сокращения длинных флагов (`--prefi`, `--glob`): куда тогда ставит — не гадаем.
    const short = /^--?([a-z]{2,})$/.exec(flag)?.[1];
    if (short && (program === "npm" || program === "pnpm") &&
      ["prefix", "dir", "global", "location"].some((full) => full.startsWith(short) && flag !== `--${full}`)) return false;
    if (INSTALL_FOLDER[program]!.includes(flag)) folder = knownFolder(start, value ?? own[++i] ?? "");
  }
  if (folder === undefined) return false;
  const path = folder.replace(/^\/~(?=\/|$)/, /^\/(home\/[^/]+|root)(?=\/)/.exec(root)?.[0] ?? "/~");
  const within = (inner: string, outer: string) => inner === outer || inner.startsWith(posix.join(outer, "/"));
  return !within(path, root) && !within(root, path);
}

/** Флаги подключения к PostgreSQL — у `createdb` и `dropdb` обязаны совпасть: иначе это разные серверы. */
const PG_CONNECTION: [string, string][] = [["-h", "--host"], ["-p", "--port"], ["-U", "--username"], ["", "--maintenance-db"]];
const PG_OTHER = ["-w", "--no-password", "-W", "--password", "-e", "--echo"];
const PG_OWN: Record<string, string[]> = {
  createdb: ["-O", "--owner", "-T", "--template", "-E", "--encoding", "-l", "--locale", "-D", "--tablespace"],
  dropdb: ["--if-exists", "-f", "--force"],
};
const PG_VALUED = [...PG_CONNECTION.map(([, long]) => long), ...PG_OWN.createdb!.filter((flag) => flag.startsWith("--"))];

/** Сервер и имя базы из буквального `createdb X` или `dropdb X`; незнакомый флаг или имя из переменной — `null`. */
function databaseOf(words: string[]): string | null {
  const [program = "", ...args] = words;
  if (!Object.hasOwn(PG_OWN, program)) return null;
  const { flags, rest } = options(args, "hpUOTElD", PG_VALUED);
  const allowed = [...PG_CONNECTION.flat(), ...PG_OTHER, ...PG_OWN[program]!];
  const [name = ""] = rest;
  if (rest.length !== 1 || !/^[A-Za-z_][\w-]*$/.test(name) || flags.some(([flag]) => !allowed.includes(flag))) return null;
  return JSON.stringify([...PG_CONNECTION.map((names) => lastValue(flags, names) ?? null), name]);
}

// --- запись в файлы проекта (ADR-0032)

const SED_IN_PLACE = /^(-[nErsuz]*i|--in-place)/;

/** Файлы, в которые пишет сама программа: `tee`, `sed -i` и приёмник `cp` и `mv`. Перенаправления — отдельно. */
function writtenBy(program: string, args: string[]): string[] {
  if (program === "tee") return positional(args);
  if (program === "sed") {
    if (!args.some((arg) => SED_IN_PLACE.test(arg))) return [];
    const { flags, rest } = options(args.filter((arg) => !SED_IN_PLACE.test(arg)), "efl",
      ["--expression", "--file", "--line-length"]);
    const scripted = flags.some(([flag]) => ["-e", "-f", "--expression", "--file"].includes(flag));
    return scripted ? rest : rest.slice(1); // без `-e` первое слово — сам скрипт
  }
  if (program !== "cp" && program !== "mv") return [];
  const { flags, rest } = options(args, "tS", ["--target-directory", "--suffix"]);
  const folder = lastValue(flags, ["-t", "--target-directory"]);
  if (folder !== undefined) return [folder];
  return rest.length > 1 ? [rest.at(-1)!] : [];
}

const isListed = (local: string, entries: string[]) =>
  entries.some((entry) => globToRegExp(posix.join(entry, ".")).test(local));

const inProject = (local: string) => local !== ".." && !local.startsWith("../");

/** Категория записи в файл по его пути от корня проекта. */
function placeCategory(local: string, ctx: WatchContext): Category | null {
  return strictest([
    isListed(local, ctx.rules.schemaPaths) ? "schema" : null,
    inProject(local) && AUTORUN.test(local) ? "service" : null,
    isListed(local, ctx.rules.apiPaths) ? "public_api" : null,
  ]);
}

/** Категория по самой команде, без учёта путей. */
function inspect(words: string[]): Category | null {
  const [program, args] = unwrap(words);
  const [first] = positional(args, ownFlags(program));
  switch (program) {
    case "git":
      return git(args);
    case "gh":
      return gh(args);
    case "npm":
    case "pnpm":
    case "yarn":
    case "bun":
      return nodeManager(program, args);
    case "fly":
    case "flyctl":
      return fly(args);
    case "terraform":
    case "tofu": { // `-chdir=…` значение несёт слитно
      const [sub] = positional(args);
      return sub === "apply" || sub === "destroy" ? "irreversible" : null;
    }
    case "kubectl":
      return kubectl(args);
    case "helm": { // `delete` и `un` — другие имена `uninstall`
      const [sub = ""] = positional(args, HELM_FLAGS);
      return ["install", "upgrade", "uninstall", "delete", "un", "rollback"].includes(sub) ? "irreversible" : null;
    }
    case "aws":
      return aws(args);
    case "psql":
    case "mysql":
    case "sqlite3":
      return destructiveSql(args);
    case "dropdb":
      return "irreversible";
    case "redis-cli":
      return /^flush(all|db)$/i.test(positional(args, REDIS_FLAGS)[0] ?? "") ? "irreversible" : null;
    case "curl":
      return curl(args);
    case "wget":
      return wget(args);
    case "ssh":
      return positional(args, SSH_FLAGS).length ? "irreversible" : null;
    case "scp":
      return copiesAway(args, SCP_FLAGS);
    case "rsync":
      return copiesAway(args, RSYNC_FLAGS);
    case "vercel":
      return first === "deploy" || args.includes("--prod") ? "irreversible" : null;
    case "netlify":
      return first === "deploy" ? "irreversible" : null;
    case "docker":
      return docker(args);
    case "docker-compose":
      return compose(args);
    case "apt":
    case "apt-get":
      return positional(args, APT_FLAGS)[0] === "install" ? "service" : null;
    case "cargo": {
      // `+nightly` — выбор тулчейна
      const [sub] = positional(args.filter((arg) => !arg.startsWith("+")), ownFlags(program));
      if (sub === "publish") return "irreversible";
      return sub === "add" || sub === "remove" ? "dependency" : null;
    }
    case "pip":
    case "pip3": {
      const [sub, ...names] = positional(args, PIP_FLAGS);
      return sub === "install" && names.some((name) => !/^[./]/.test(name)) ? "dependency" : null;
    }
    case "uv":
      if (first === "pip") return inspect(["pip", ...args.slice(args.indexOf("pip") + 1)]);
      return first === "add" || first === "remove" ? "dependency" : null;
    case "poetry":
      return first === "add" || first === "remove" ? "dependency" : null;
    case "twine":
      return first === "upload" ? "irreversible" : null;
    case "crontab": // всё, кроме `-l`, меняет расписание (ADR-0032)
      return options(args, "u", []).flags.some(([flag]) => flag === "-l") ? null : "service";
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
function removed(program: string, args: string[], dir: string, root: string): string[] {
  const resolved = (targets: string[], base: string) =>
    targets.flatMap((target) => braces(target, root)).map((target) => resolveTarget(base, target));
  if (program === "rm" || program === "unlink") return resolved(positional(args), dir);
  if (program !== "git") return [];
  const [sub, ...rest] = skipFlags(args, GIT_FLAGS);
  if (sub !== "rm" || rest.includes("--dry-run") || rest.includes("-n")) return [];
  const flags = args.slice(0, args.indexOf(sub));
  const base = flags.reduce((from, flag, i) => (flags[i - 1] === "-C" ? resolveTarget(from, flag) : from), dir);
  return resolved(positional(rest), base);
}

/** Есть ли среди того, что найдёт `find`, файлы под git. */
function findsTracked(args: string[], dir: string, ctx: WatchContext): boolean {
  const starts = findStarts(args);
  // Имя сужает поиск; с отрицанием и `-o` берётся всё дерево.
  const simple = !args.some((arg) => ["!", "-not", "-o"].includes(arg));
  const name = simple && args.includes("-name") ? globToRegExp(args[args.indexOf("-name") + 1] ?? "*") : null;
  const tracked = new Set([...ctx.tracked].filter((file) => !name || name.test(posix.basename(file))));
  return starts.flatMap((start) => braces(start, ctx.cwd))
    .some((start) => hitsTracked(resolveTarget(dir, start), { ...ctx, tracked }));
}

/** Что `programs` делают с тем, что нашёл `find`: по конвейеру или через `$( … )`. */
function consumed(programs: string[], { args, dir }: Search, ctx: WatchContext): Category | null {
  if (programs.some((program) => CHANGERS.includes(program)) && hitsAbove("find", [...args, "-delete"], dir, ctx.cwd)) {
    return "irreversible";
  }
  return programs.some((program) => REMOVERS.includes(program)) && findsTracked(args, dir, ctx) ? "delete" : null;
}

/** Куда перейдёт `cd`; цель, которую не вычислить, — осторожно считаем корнем проекта. */
function changeDir(args: string[], dir: string, root: string): string {
  if (args.includes("-")) return root;
  const target = positional(args)[0] ?? "~";
  return /\$(?!\{?(HOME|PWD)\b)/.test(target) ? root : resolveTarget(dir, target);
}

/** Стек папок после `cd`, `pushd` и `popd`; текущая — первая. */
function moveDirs(program: string, args: string[], dirs: string[], root: string): string[] {
  const [current = root, ...saved] = dirs;
  if (program === "cd") return [changeDir(args, current, root), ...saved];
  if ((program !== "pushd" && program !== "popd") || args.includes("-n")) return dirs;
  // `+N` и `-N` крутят стек — папку не вычисляем.
  if (args.some((arg) => /^[+-]\d+$/.test(arg))) return [root, ...saved];
  if (program === "popd") return saved.length ? saved : [root];
  if (positional(args).length) return [changeDir(args, current, root), ...dirs];
  const [other = root, ...rest] = saved;
  return [other, current, ...rest];
}

/** Текст, который уходит оболочке на выполнение: `-c`, heredoc, here-string или `echo … |`. */
function shellInput(args: string[], heredocs: string[], piped: Command | undefined): string[] {
  const script = inlineScript(args);
  return script !== null ? [script] : standardInput(heredocs, piped);
}

/** Что видно на входе команды: свой heredoc или here-string и `echo … |`. */
function standardInput(heredocs: string[], piped: Command | undefined): string[] {
  if (!piped) return heredocs;
  const [program, text] = unwrap(piped.words);
  return program === "echo" || program === "printf" ? [...heredocs, positional(text).join(" ")] : heredocs;
}

/** Переменные оболочки, в которые попало найденное `find`: `a` — `$a` (он же `a[0]`), `a[]` — элементы массива. */
type Variables = Map<string, Search[]>;

/** `find`, чьё найденное слова берут из переменных. */
function referenced(words: string[], variables: Variables): Search[] {
  return words.flatMap((word) =>
    [...word.matchAll(/\$\{?[#!]?(\w+)/g)].flatMap(([, name]) =>
      [...(variables.get(name!) ?? []), ...(variables.get(`${name}[]`) ?? [])]));
}

/** Пишет в `a`, в один элемент массива или в массив целиком; `append` — прежнее остаётся. */
function store(variables: Variables, name: string, place: "scalar" | "element" | "array", append: boolean,
  value: Search[]): void {
  const key = place === "scalar" ? name : `${name}[]`;
  if (place === "array" && !append) variables.delete(name);
  const kept = append || place === "element" ? variables.get(key) ?? [] : [];
  variables.set(key, [...new Set([...kept, ...value])]);
}

/** Запоминает `x=$(find …)`, `export x=$y`; другое значение стирает прежнее, но `a=x` — не элементы массива. */
function assign(words: string[], arrays: Set<string>, substituted: Search[], variables: Variables): void {
  for (const word of words) {
    const [match = "", name, index, append] = ASSIGNMENT.exec(word) ?? [];
    if (!name) continue;
    const value = [...(word.includes("$()") ? substituted : []), ...referenced([word], variables)];
    // `declare -a a="(…)"` bash читает как массив: такое значение ничего не стирает и переживает `a=x`.
    const quoted = word.startsWith("(", match.length);
    const place = arrays.has(word) && !index ? "array" : index || quoted ? "element" : "scalar";
    store(variables, name, place, !!append, value);
  }
}

/** Имена у `read` и `mapfile`: в связке (`-td ''`, `-rn100`) значение берёт первый такой флаг — остаток или слово следом. */
function variableNames(args: string[], withValue: string): string[] {
  const names: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("-")) {
      names.push(arg);
      continue;
    }
    const at = [...arg].findIndex((letter, j) => j > 0 && withValue.includes(letter));
    if (at < 0) continue;
    const attached = arg.slice(at + 1);
    // Значение `-a` — само имя массива: слово следом остаётся в списке имён.
    if (arg[at] === "a") names.push(...(attached ? [attached] : []));
    else if (!attached) i++;
  }
  return names;
}

/** Переменные, которые команда заполняет не присваиванием (`for f in`, `read`, `mapfile`, `printf -v`); `a[]` — массив. */
function filled(program: string, args: string[]): string[] {
  if (program === "for" || program === "select") return args.slice(0, 1);
  if (program === "mapfile" || program === "readarray") return [`${variableNames(args, "dnOsuCc")[0] ?? "MAPFILE"}[]`];
  if (program === "printf") return args[0]?.startsWith("-v") ? [args[0].slice(2) || (args[1] ?? "")] : [];
  if (program !== "read") return [];
  // `-a имя`: читается только этот массив, остальные имена bash не трогает.
  const flag = args.findIndex((arg) => /^-[^adinNptu]*a/.test(arg));
  if (flag >= 0) return [`${args[flag]!.slice(args[flag]!.indexOf("a") + 1) || (args[flag + 1] ?? "")}[]`];
  const names = variableNames(args, "adinNptu").filter((name) => /^\w+(\[.*\])?$/.test(name));
  return names.length ? names : ["REPLY"];
}

/** Слова команды; значение `env -S` уже разобрано на слова, чтобы было видно и `xargs` внутри него. */
function codeOf({ words }: Command): string[] {
  const code = words[0] === "function" ? words.slice(2) : words; // `function f { … }`
  const at = code.findIndex((word) => posix.basename(word) === "env");
  const split = at < 0 ? null : splitString(code.slice(at + 1));
  return split ? [...code.slice(0, at + 1), ...split] : code;
}

/** Ключевые слова, открывающие и закрывающие составные, — в начале команды. */
function keywords(code: string[]): string[] {
  const end = code.findIndex((word) => !KEYWORDS.has(word) && !OPENERS.has(word) && !CLOSERS.has(word));
  return end < 0 ? code : code.slice(0, end);
}

/** Команда, закрывающая каждую составную, по порядку открытия: на ней стоит вход тела — `done < <(find …)`. */
function closersOf(commands: Command[]): (Command | undefined)[] {
  const closers: (Command | undefined)[] = [];
  const open: number[] = [];
  for (const command of commands) {
    for (const word of keywords(codeOf(command))) {
      if (OPENERS.has(word)) open.push(closers.push(undefined) - 1);
      else if (CLOSERS.has(word) && open.length) closers[open.pop()!] = command;
    }
  }
  return closers;
}

/**
 * `searches` — сюда складываются все `find` скрипта: их вывод может забрать внешняя команда; так же уходит наружу
 * найденное скриптом из `sh -c` и `eval`: `sh -c 'find src' | xargs rm`.
 * `stdin` — `find`, чей вывод приходит скрипту на вход: `find … | sh -c 'xargs rm'`.
 */
function classifyScript(script: string, ctx: WatchContext, start: string, searches: Search[] = [],
  variables: Variables = new Map(), stdin: Search[] = [], top = false): Category | null {
  const found: (Category | null)[] = [];
  let dirs = [start];
  let list = dirs; // папки в начале списка `a && b`: в них вернёт `&`
  const subshells: [string[], string[]][] = [];
  // `feeds` — `find`, чьё найденное получает вся составная: `find … | while …`, `for f in $(find …)`,
  // `done < <(find …)`.
  const compounds: { dirs: string[]; list: string[]; isolated: boolean; feeds: Search[] }[] = [];
  let previous: Command | undefined;
  let feed: Search[] = []; // `find`, чей вывод идёт по конвейеру
  const groups: { input: Search[]; output: Search[] }[] = []; // то же на входе и выходе `( … )` и составных команд
  const closeGroup = () => {
    feed = [...new Set([...(groups.pop()?.output ?? []), ...feed])];
  };
  const commands = parse(script);
  const closers = closersOf(commands);
  let opened = 0;
  let lost = false; // папка оболочки дальше неизвестна
  // Что достоверно, пока команды связаны через `&&`: папка после `cd` и базы, созданные этим же вызовом.
  let sure: string | undefined = top ? start : undefined;
  const created = new Set<string>();
  const schemas: Schemas = { variables: temporaryVariables(commands), created: new Set(), server: "" };
  // Вывод в файл или в `>( … )` уносит имя из `.claude` дальше конвейера: `ls -d .claude > l; xargs rm < l`.
  const writes = script.includes(">(") || commands.some((command) => command.outputs.length > 0);
  for (const [index, command] of commands.entries()) {
    const { words, redirects, heredocs, substitutions, open, close, op } = command;
    for (let i = 0; i < open; i++) subshells.push([dirs, list]);
    if (open) list = dirs;
    const piped = previous?.op === "|" ? previous : undefined;
    if (previous && previous.op !== "&&" && previous.op !== "|") {
      sure = undefined;
      created.clear();
    }
    // Что эта команда выполнилась удачно, дальше по `&&` верно только вне составных и не после `||`.
    const binding = op === "&&" && !groups.length && !command.definition && [undefined, "&&", ";"].includes(previous?.op);
    const known = sure === (dirs[0] ?? ctx.cwd) ? sure : undefined;
    if (words.some((word) => /^PG[A-Z]+(\+?=|$)/.test(word))) created.clear(); // сменили сервер
    // Схемам `PGOPTIONS` не помеха: им задают `search_path`, а не сервер.
    if (words.some((word) => /^PG(?!OPTIONS\b)[A-Z]+(\+?=|$)/.test(word))) schemas.created.clear();
    const named = words[0] === "function"; // `function f { … }`
    const code = codeOf(command);
    const [program, args, chdirs] = unwrap(code);
    const shellDir = dirs[0] ?? ctx.cwd;
    // `env -C`, `uv --directory` и `poetry -C` меняют папку команды, но не оболочки: `$PWD`, `$( … )` и `>` считаются от прежней.
    const dir = chdirs.reduce((from, to) => changeDir([to], from, ctx.cwd), shellDir);
    const expanded = (list: string[]) =>
      dir === shellDir ? list : list.map((word) => word.replace(/\$\{?PWD\}?/g, () => masked(shellDir)));
    const paths = expanded(args);
    const substituted: Search[] = [];
    // Перенаправление после `)` — ещё та же подоболочка.
    if (!piped && !(previous?.close && !words.length)) feed = groups.at(-1)?.input ?? stdin;
    const input = feed;
    // Подстановка наследует вход команды и может отдать его своими словами: `rm $(cat)`, `echo $(xargs rm)`.
    for (const inner of substitutions) {
      found.push(classifyScript(inner, ctx, shellDir, substituted, new Map(variables), input));
      substituted.push(...input);
    }
    const fed = [...substituted, ...referenced([...words, ...redirects, ...heredocs], variables)];
    searches.push(...fed); // `$(echo $(find …))`: найденное уходит и дальше наружу
    for (const search of fed) found.push(consumed(applied(code), search, ctx));
    assign(program === "" ? words : /^(export|local|declare|typeset|readonly)$/.test(program) ? args : [],
      command.arrays, substituted, variables);
    // `code` и `args` — ещё и с разобранным значением `env -S`: в `words` оно одно слово.
    // Только сам скрипт вызова, вне скобок и составных: в `sh -c`, `$( … )` и прочих вложенных `.claude` не читаем.
    const reading = top && !writes && !lost && !open && !groups.length && readingPipeline(commands, index);
    if (expanded([...words, ...code, ...args, ...command.patterns]).some((word) =>
      isProtected(word, dir, ctx.cwd) && !(reading && (ownClaude(word, dir, ctx.cwd) ||
        (anyReading.on && !code.some((part) => PLACEHOLDER.test(part))))))) found.push("irreversible");
    const certain = words[0] === "cd" && !args.some((arg) => arg === "-" || /^~(?!\/|$)|\$(?!\{?(HOME|PWD)\b)/.test(arg));
    lost ||= program === "." || (!certain && words.some((word) => /^(cd|pushd|popd|eval|source)$/.test(word)));
    if (redirects.some((word) => isProtected(word, shellDir, ctx.cwd))) found.push("irreversible");
    // `>` считается от папки оболочки, файлы программы — от её собственной.
    for (const [base, targets] of [[shellDir, command.outputs], [dir, writtenBy(program, paths)]] as const) {
      for (const target of targets.flatMap((target) => braces(target, ctx.cwd))) {
        found.push(placeCategory(posix.relative(ctx.cwd, resolveTarget(base, target)), ctx));
      }
    }
    if (hitsAbove(program, paths, dir, ctx.cwd)) found.push("irreversible");
    const targets = removed(program, paths, dir, ctx.cwd);
    if (targets.some((target) => hitsTracked(target, ctx))) found.push("delete");
    // Папка `.git` или всё внутри неё: с ней уходит история.
    if (targets.some((target) => /\/\.git(\/\*+)?$/.test(target))) found.push("irreversible");
    const sql = SQL_CLIENT.test(program);
    if (sql) { // `cat <<EOF | psql` — heredoc у соседа по конвейеру
      schemas.server = program === "psql" ? psqlServer(args) : "";
      // Аргументы первыми: `-c` выполняется без чтения входа, и `create` со входа его не оправдывает.
      found.push(destructiveSql([...args, ...standardInput(heredocs, piped), ...(piped?.heredocs ?? [])],
        program === "mysql" ? undefined : schemas)); // в mysql схема — это база
    }
    if (program === "find" && findRuns(paths, REMOVERS) && findsTracked(paths, dir, ctx)) found.push("delete");
    if (code.some((word) => posix.basename(word) === "xargs")) {
      // `find … | xargs rm`: найденное получает программа после `xargs`.
      for (const search of feed) found.push(consumed(applied(code), search, ctx));
    }
    const takes = code.some((word) => PLACEHOLDER.test(word));
    if (takes) {
      for (const search of compounds.flatMap((compound) => compound.feeds)) {
        found.push(consumed(applied(code), search, ctx));
      }
    }
    if (program === "echo" || program === "printf") feed = [...feed, ...fed]; // `echo $files | xargs rm`
    if (program === "find") {
      const search = { args: paths, dir };
      feed = [...feed, search];
      searches.push(search);
    }
    for (let i = 0; i < open; i++) groups.push({ input, output: [] });
    const database = databaseOf(words);
    const temporary = words[0] === "dropdb" && database !== null && created.delete(database);
    if (words[0] === "createdb" && database !== null && binding) created.add(database);
    const category = temporary || sql ? null : inspect(code); // SQL уже разобран выше
    found.push(category === "dependency" && installsOutside(code, known, ctx.cwd) ? null : category);
    if (words[0] === "cd" && binding && !args.includes("-")) sure = knownFolder(known, positional(args)[0] ?? "~");
    else if (words.some((word) => /^(cd|pushd|popd)$/.test(word))) sure = undefined;
    // `eval` и `source` меняют и папку оболочки, и окружение с адресом сервера: дальше ничего не достоверно.
    if (/^(eval|source|\.)$/.test(program)) {
      sure = undefined;
      created.clear();
      schemas.created.clear();
    }
    const printed: Search[] = [];
    found.push(classifyPackageScript(code, ctx, dir, input, printed));
    feed = [...feed, ...printed];
    searches.push(...printed);

    // Кавычки после разбора не различить: `$PWD` во вложенном скрипте — папка обёртки (`'…'`) или оболочки (`"…"`),
    // поэтому проверяем оба прочтения.
    // Вход команды достаётся скрипту из `-c` и `eval`; в остальных случаях вход оболочки — сам скрипт.
    const runs = (scripts: string[], stdin: Search[]) => {
      const output: Search[] = [];
      for (const inner of new Set([...scripts, ...expanded(scripts)])) {
        found.push(classifyScript(inner, ctx, dir, output, new Map(), stdin));
      }
      feed = [...feed, ...output];
      searches.push(...output);
    };
    if (SHELL.test(program)) runs(shellInput(args, heredocs, piped), inlineScript(args) === null ? [] : input);
    else if (program === "eval") runs([args.join(" ")], input);
    else if (/^(python[\d.]*|node|ruby|perl)$/.test(program) &&
        heredocs.some((body) => PROTECTED.some((pattern) => pattern.test(body.replaceAll("\\/", "/"))))) {
      found.push("irreversible");
    }
    // Команда после `find -exec` — по той же таблице, и скрипт из её `sh -c` тоже.
    for (const exec of program === "find" ? execs(args) : []) {
      found.push(inspect(exec), classifyPackageScript(exec, ctx, dir, [], []));
      const [run, runArgs] = unwrap(exec);
      const inner = SHELL.test(run) ? inlineScript(runArgs) : null;
      if (inner !== null) runs([inner], []);
    }

    // Составная команда в конвейере, фоне и тело функции папку наружу не меняют.
    // `{` функции может стоять на следующей строке после `function f`.
    const body = named || command.definition || command.coproc || (previous?.words[0] === "function" && previous.words.length === 2);
    let grouped = open > 0; // команда открывает `( … )` или составную: сама она не звено конвейера
    let outer = open === 0; // тело изолирует только внешняя составная: `cd` во вложенной действует до конца тела
    for (const word of keywords(code)) {
      if (OPENERS.has(word)) {
        grouped = true;
        const feeds = [...(piped ? input : stdin), ...(word === "for" || word === "select" ? fed : [])];
        const closer = closers[opened++];
        for (const inner of closer?.substitutions ?? []) {
          found.push(classifyScript(inner, ctx, dir, feeds, new Map(variables)));
        }
        feeds.push(...referenced([...(closer?.redirects ?? []), ...(closer?.heredocs ?? [])], variables));
        compounds.push({ dirs, list, isolated: outer && (!!piped || body), feeds });
        outer = false;
        groups.push({ input, output: [] });
      } else if (CLOSERS.has(word)) {
        closeGroup();
        const before = compounds.pop();
        if (before && (before.isolated || op === "|" || op === "&")) ({ dirs, list } = before);
      }
    }
    // Найденное, попавшее в переменную не присваиванием: дальше оно идёт за `$имя`, и после цикла тоже.
    // `printf` со входа не читает: в переменную идёт только то, что есть в его словах.
    const taken = ["for", "select", "printf"].includes(program) ? fed
      : [...fed, ...(piped ? input : stdin), ...compounds.flatMap((compound) => compound.feeds)];
    // `mapfile -O` прежнее значение не стирает.
    const appends = (program === "mapfile" || program === "readarray") &&
      args.some((arg) => /^-[^dnOsuCc]*O/.test(arg));
    for (const target of filled(program, args)) {
      const [name = "", index] = target.split("[");
      const place = index === undefined ? "scalar" : index === "]" ? "array" : "element";
      store(variables, name, place, appends, taken);
    }
    if (op !== "|" && (!command.coproc || grouped) && (!piped || grouped)) dirs = moveDirs(program, args, dirs, ctx.cwd);
    if (op === "&") dirs = list;
    for (let i = 0; i < close; i++) {
      [dirs, list] = subshells.pop() ?? [dirs, list];
      closeGroup();
    }
    // Конвейер кончился — его вывод уходит на выход объемлющей группы.
    if (op !== "|") groups.at(-1)?.output.push(...feed);
    if (op === ";" || op === "&") list = dirs;
    previous = command;
  }
  return strictest(found);
}

/**
 * `env -S 'git${X} push'`: env раскроет чужую переменную, возможно в пустоту. Проверяем оба прочтения — как
 * написано (переменная может нести найденное `find`) и без неё.
 */
function classifyCommand(script: string, ctx: WatchContext): Category | null {
  Object.assign(envReading, { drop: false, seen: false });
  const read = () => {
    scriptRuns.running.clear();
    scriptRuns.done.clear();
    return classifyScript(script, ctx, ctx.cwd, [], new Map(), [], true);
  };
  const written = read();
  if (!envReading.seen) return written;
  envReading.drop = true;
  return strictest([written, read()]);
}

// --- инструменты, кроме Bash

/** Поля `package.json`, которые меняют набор или версии зависимостей. */
const PACKAGE_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies",
  "bundleDependencies", "bundledDependencies", "overrides", "resolutions"];

/** JSON с отсортированными ключами: перестановка строк — не изменение. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
    : item);
}

/** Зависимости из `package.json`; null — это не JSON. */
function packageDependencies(text: string): string | null {
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, "") || "{}");
  } catch {
    return null;
  }
  const fields = Object(json) as Record<string, unknown>;
  const values = [...PACKAGE_FIELDS.map((name) => fields[name]), Object(fields.pnpm).overrides];
  // Пустая секция — то же, что отсутствующая.
  return canonical(values.map((value) => (canonical(value ?? {}) === "{}" ? null : value)));
}

/** Строки, комментарии, пробелы, скобки, перевод строки, прочее. */
const TOML_TOKEN =
  /("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'[^'\n]*')|(#[^\n]*)|([ \t\r]+)|([[{])|([\]}])|(\n)|([^])/g;
const TOML_KEY = /^(?:"(?:\\.|[^"\\])*"|'[^']*'|[^="'])*/;

/** Записи о зависимостях из `Cargo.toml` без комментариев и оформления. Разбор без библиотеки, по строкам TOML. */
function cargoDependencies(text: string): string {
  const statements: string[] = [];
  let statement = "";
  let depth = 0;
  for (const [token, , comment, space, open, close, newline] of `${text}\n`.matchAll(TOML_TOKEN)) {
    if (open) depth++;
    if (close) depth--;
    if (newline && depth <= 0) {
      if (statement) statements.push(statement);
      statement = "";
    } else if (!comment && !space && !newline) statement += token;
  }

  let table = "";
  const found: string[] = [];
  for (const line of statements) {
    const header = line.startsWith("[");
    if (header) table = line.replace(/^\[+|\]+$/g, "");
    const full = header ? table : table ? `${table}.${line}` : line;
    const keys = (TOML_KEY.exec(full)?.[0].match(/"[^"]*"|'[^']*'|[^."']+/g) ?? []).map((key) =>
      key.replace(/^["']|["']$/g, ""));
    const at = keys.findIndex((key) => /^((dev|build)[-_])?dependencies$/.test(key));
    // Голый заголовок `[dependencies]` ничего не добавляет, а `[dependencies.serde]` — добавляет.
    const dependency = at >= 0 && (!header || at < keys.length - 1);
    if (dependency || keys[0] === "patch" || keys[0] === "replace") found.push(full);
  }
  return found.sort().join("\n");
}

/** Текст файла после `Write` или `Edit`; неудачная правка файл не меняет. */
function edited(tool: string, input: Record<string, unknown>, before: string): string {
  if (tool === "Write") return String(input.content ?? "");
  const [from, to] = [input.old_string, input.new_string].map((text) => String(text ?? "").replace(/\r\n/g, "\n"));
  const text = before.replace(/\r\n/g, "\n");
  if (!from) return text || to!;
  if (input.replace_all === true) return text.split(from).join(to);
  return text.replace(from, () => to!);
}

function changesDependencies(tool: string, input: Record<string, unknown>, path: string, ctx: WatchContext): boolean {
  const file = posix.basename(path);
  if (file !== "package.json" && file !== "Cargo.toml") return false;
  const before = ctx.readFile(path) ?? "";
  const after = edited(tool, input, before);
  if (file === "Cargo.toml") return cargoDependencies(before) !== cargoDependencies(after);
  const [old, next] = [packageDependencies(before), packageDependencies(after)];
  // Сломанный JSON не сравнить: иначе зависимость прошла бы за две правки.
  return old === null || next === null ? before !== after : old !== next;
}

/** Файл есть, меняется, и без строк `import … from …` он тот же (ADR-0032). */
function changesOnlyImports(tool: string, input: Record<string, unknown>, path: string, ctx: WatchContext): boolean {
  const text = ctx.readFile(path);
  if (text === null) return false;
  const before = tool === "Edit" ? text.replace(/\r\n/g, "\n") : text; // `edited` сравнивает Edit без `\r`
  const after = edited(tool, input, before);
  return before !== after && withoutImports(before) === withoutImports(after);
}

/** Правка кода вне `apiPaths` меняет набор строк с маршрутом `/api/` (ADR-0032). */
function changesRoutes(tool: string, input: Record<string, unknown>, path: string, ctx: WatchContext): boolean {
  if (tool === "NotebookEdit") return false;
  const local = posix.relative(ctx.cwd, path);
  if (!inProject(local) || !CODE.test(local) || TEST.test(local)) return false;
  const text = ctx.readFile(path);
  // Файла не прочитать — `Edit` сравниваем по его фрагментам.
  const [before, after] = text === null && tool === "Edit"
    ? [String(input.old_string ?? ""), String(input.new_string ?? "")]
    : [text ?? "", edited(tool, input, text ?? "")];
  return routeLines(before) !== routeLines(after);
}

/** `Write`, `Edit`, `NotebookEdit`: категория по пути, маршрутам и изменению зависимостей. */
function classifyEdit(tool: string, input: Record<string, unknown>, ctx: WatchContext): Category | null {
  const target = tool === "NotebookEdit" ? input.notebook_path : input.file_path;
  if (typeof target !== "string") return null;
  const path = posix.resolve(ctx.cwd, target);
  const local = posix.relative(ctx.cwd, path);
  const api = isListed(local, ctx.rules.apiPaths);
  const place = placeCategory(local, ctx);
  return strictest([
    place === "public_api" ? null : place,
    /^(docker-compose|compose\.y.*ml$)/.test(posix.basename(path)) ? "service" : null,
    (api ? !changesOnlyImports(tool, input, path, ctx) : changesRoutes(tool, input, path, ctx)) ? "public_api" : null,
    changesDependencies(tool, input, path, ctx) ? "dependency" : null,
  ]);
}

/** Пути, которые называет вход инструмента. Содержимое файлов и шаблоны поиска — не пути. */
function toolPaths(tool: string, input: Record<string, unknown>, cwd: string): string[] {
  const paths = [input.file_path, input.notebook_path, input.path].filter((path) => typeof path === "string");
  if (tool === "Glob" && typeof input.pattern === "string") {
    const base = resolveTarget(cwd, typeof input.path === "string" ? input.path : ".");
    paths.push(resolveTarget(base, input.pattern));
  }
  return paths;
}

/** Инструмент только читает. `..` после glob в шаблоне схлопывается не так, как его обходят на диске. */
function readsOnly(tool: string, input: Record<string, unknown>): boolean {
  return READING_TOOLS.includes(tool) && !(tool === "Glob" && String(input.pattern).includes(".."));
}

export const classify: Classify = ({ tool, input }, ctx) => {
  const fields = Object(input) as Record<string, unknown>;
  if (tool === "Bash") {
    return typeof fields.command === "string" ? classifyCommand(fields.command, ctx) : null;
  }
  if (tool === "AskUserQuestion") return "question";
  const reading = readsOnly(tool, fields);
  const hitsProtected = toolPaths(tool, fields, ctx.cwd).some((path) =>
    braces(path, ctx.cwd).some((variant) => atProtected(resolveTarget(ctx.cwd, variant), ctx.cwd)) &&
    !(reading && ownClaude(path, ctx.cwd, ctx.cwd)));
  if (hitsProtected) return "irreversible";
  return ["Write", "Edit", "NotebookEdit"].includes(tool) ? classifyEdit(tool, fields, ctx) : null;
};

/**
 * `irreversible` только из-за чтения защищённых путей: Claude получает отказ без `held` (ADR-0032). Любая другая
 * причина или сомнение — false.
 */
export function onlyReads(call: Parameters<Classify>[0], ctx: WatchContext): boolean {
  if (classify(call, ctx) !== "irreversible") return false;
  if (call.tool !== "Bash") return readsOnly(call.tool, Object(call.input) as Record<string, unknown>);
  anyReading.on = true;
  try {
    return classify(call, ctx) === null;
  } finally {
    anyReading.on = false;
  }
}
