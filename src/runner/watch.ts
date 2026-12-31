// What counts as a decision (SPEC §6). A pure function: reads no disk or git, everything comes in WatchContext.
// Shell parsing is approximate: drift catches bypasses through a script (ADR-0009).
import { posix } from "node:path";
import type { Category, Classify, WatchContext } from "../contract.ts";
import { AUTORUN, CODE, routeLines, TEST, withoutImports } from "./drift.ts";

/** From the strictest category to the mildest. */
const STRICTNESS: Category[] = ["irreversible", "delete", "schema", "service", "public_api", "dependency"];

function strictest(found: (Category | null)[]): Category | null {
  return STRICTNESS.find((category) => found.includes(category)) ?? null;
}

// --- shell parsing

type Command = {
  words: string[];
  quotedAt?: number; // index of the first word in `words` that had quotes or `\`
  redirects: string[];
  outputs: string[]; // targets of output redirections, except `/dev/null` and descriptors
  arrays: Set<string>; // words like `x=( … )`: `"(x)"` and `\(x` look the same after parsing, but they are scalars
  heredocs: string[]; // and here-string: everything that goes to the command's input
  substitutions: string[]; // `$( … )` and backticks: executed in the folder of their command
  patterns: string[]; // branch patterns of `case … in`: not commands, but paths in them are checked too
  open: number; // how many subshells opened before the command
  close: number; // and closed after it
  definition: boolean; // `name()` stands before the command: it is a function body
  coproc: boolean; // started via `coproc`: does not change the shell's folder
  op: string; // separator after the command
};

function emptyCommand(): Command {
  return { words: [], redirects: [], outputs: [], arrays: new Set(), heredocs: [], substitutions: [], patterns: [], open: 0, close: 0, definition: false, coproc: false, op: "" };
}

const ANSI_ESCAPES: Record<string, string> = { n: "\n", t: "\t", "'": "'", '"': '"', "\\": "\\" };

/**
 * A `$'…'` string, `$` is at `from`: the expanded text and the index of the closing (first unescaped) apostrophe.
 * `\x`, `\u` and octal stay as text (A-64). Inside `"…"` these are not quotes: the caller checks that.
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

/** End of `$( … )`: index of the matching bracket, taking quotes and nesting into account. */
function closing(script: string, from: number): number {
  let depth = 1;
  let quote = "";
  for (let i = from; i < script.length; i++) {
    const char = script[i];
    if (char === "\\" && quote !== "'") i++;
    else if (quote) {
      if (char === quote) quote = "";
    } else if (char === "$" && script[i + 1] === "$") i++; // `$$'…'` is the PID and an ordinary string
    else if (char === "$" && script[i + 1] === "'") i = ansiQuoted(script, i).end;
    else if (char === "'" || char === '"') quote = char;
    else if (char === "(") depth++;
    else if (char === ")" && --depth === 0) return i;
  }
  return script.length;
}

/** End of `$( … )` with `case` inside: a pattern's `)` does not count, go on until `esac` closes the `case`. */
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

/** `$( … )` in a heredoc body with an unquoted delimiter is also executed. */
function substitutionsIn(text: string): string[] {
  return [...text.matchAll(/\$\(/g)].map(({ index }) => text.slice(index + 2, substitutionEnd(text, index + 2)));
}

/** The same in backticks, in text that will not itself become a command. */
function allSubstitutionsIn(text: string): string[] {
  return [...substitutionsIn(text), ...[...text.matchAll(/`([^`]*)`/g)].map((found) => found[1]!)];
}

/** Splits on `&&`, `||`, `;`, `|`, `&`, newlines and brackets; does not cut quotes. `cases` holds unclosed `case`. */
function parse(script: string, cases: Command[] = []): Command[] {
  const commands: Command[] = [];
  const pending: { end: string; literal: boolean; into: Command }[] = [];
  let command = emptyCommand();
  let word: string | null = null;
  let literal = false; // the word had quotes or `\`
  let target: "words" | "redirects" | "heredocs" | "delimiter" = "words";
  let quote = "";
  let operator = ""; // the redirection whose target is being read
  let branch = false; // next comes a branch pattern or `esac`
  let test = false; // inside `[[ … ]]`: `&&`, `||` and brackets in it do not split commands
  let tested = false; // the last word is the `]]` that closed the test

  const add = (text: string) => (word = (word ?? "") + text);
  /** What to put in the word in place of `$( … )`; the substitution itself is checked separately. */
  const substitute = (inner: string) => {
    command.substitutions.push(inner);
    return /^\s*pwd(\s+-[LP])?\s*$/.test(inner) ? "${PWD}" : "$()";
  };
  /** After a redirection bash does not treat `[[` and `case` as keywords. */
  const redirected = () =>
    command.redirects.length > 0 || command.heredocs.length > 0 || pending.some(({ into }) => into === command);
  const endWord = () => {
    if (word === null) return;
    if (target === "delimiter") pending.push({ end: word, literal, into: command });
    else {
      if (target === "words") {
        if (literal) command.quotedAt ??= command.words.length;
        else dropPrefix(command.words, word);
        if (tested && !literal && atKeyword([word])) { // `[[ x ]] esac`: the keyword is already another command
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
  /** Words of the current command starting at `case`, while it is a `case word in` header. */
  const caseWords = () => {
    if (redirected()) return null; // `>x case a in`: not a header, the following lines are executed
    const skip = command.words[0] === "function" ? 2 : 0;
    const words = command.words.slice(skip);
    const from = words.findIndex((before) => !KEYWORDS.has(before));
    // `\case`, `'case'`, `\! case`: a quoted word is not a keyword, neither `case` nor what precedes it.
    if ((command.quotedAt ?? Infinity) <= skip + from) return null;
    return words[from] === "case" ? words.slice(from) : null;
  };
  const endCommand = (op: string) => {
    endWord();
    target = "words";
    if (!command.words.length && !command.redirects.length && !command.heredocs.length) {
      // `( … ) |`: the pipeline comes from the whole subshell, from its last command, even after `;`, `&`, newline.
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
    // The `)` of a branch pattern does not close a subshell, `|` in it is not a pipeline.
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
    } else if (char === "\\" && (quote !== '"' || '$`"\\\n'.includes(next))) { // in `"…"` other `\` stay
      if (next !== "\n") { // bash removes the line break: the word stays a keyword
        literal = true;
        add(next);
      }
      i++;
    } else if (char === "$" && next === "$") {
      add("$$"); // as a pair: in `$$'…'` the apostrophe opens an ordinary string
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
      endWord(); // `<( … )` is the same substitution: the output goes to its command
      const end = substitutionEnd(script, i + 2);
      add(substitute(script.slice(i + 2, end)));
      i = end;
    } else if (char === ">" || char === "<" || (char === "&" && next === ">")) {
      if (word !== null && /^\d+$/.test(word)) word = null; // stream number in `2>`
      endWord();
      operator = /^(<<<|<<-?|&>>?|>>|>&|>\||<&|<>|>|<)/.exec(script.slice(i))?.[0] ?? char;
      if (operator === "<<<") target = "heredocs";
      else target = operator === "<<" || operator === "<<-" ? "delimiter" : "redirects";
      i += operator.length - 1;
    } else if (char === "\n") {
      endWord();
      // Heredoc bodies start on the next line: they are data, not commands.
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
      // `case word` and `in` may be on different lines.
      if (caseWords()?.length !== 2) endCommand(";");
    } else if (char === "(" && (word as string | null)?.endsWith("=")) {
      const end = closing(script, i + 1); // `x=( … )` is an array value; `(` in the word tells it apart from `x=$( … )`
      add(char + substitute(script.slice(i + 1, end)));
      command.arrays.add(word!);
      i = end;
    } else if (char === "(") {
      endWord();
      if (branch) { // `in(a)`: the bracket opens a pattern
        i--;
        continue;
      }
      if (next === "(" && command.words.at(-1) === "for") { // `for ((;;))`: `;;` here is not the end of a branch
        const end = closing(script, i + 1);
        command.substitutions.push(...allSubstitutionsIn(script.slice(i + 1, end)));
        endCommand(";");
        i = end;
        continue;
      }
      const empty = /^[ \t]*\)/.exec(script.slice(i + 1));
      const name = command.words.at(-1);
      endCommand(char);
      if (empty && name) { // `name()` is a function definition
        command.definition = true;
        i += empty[0].length;
      } else command.open++;
    } else if (char === ")") {
      endCommand(char);
      const last = commands.at(-1);
      if (command.open) command.open--;
      else if (last) last.close++;
    } else if (cases.length && char === ";" && (next === ";" || next === "&")) {
      endCommand(";"); // `;;`, `;&`, `;;&` end a branch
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

// --- program and arguments

const KEYWORDS = new Set(["{", "}", "!", "if", "then", "else", "elif", "do", "while", "until"]);
/** Compound commands: `cd` inside them in a pipeline, background or function body does not leak out. */
const OPENERS = new Set(["{", "if", "while", "until", "for", "select", "case"]);
const CLOSERS = new Set(["}", "fi", "done", "esac"]);

/** A keyword may come next, also after a closed compound command: `fi esac`. */
function atKeyword(words: string[]): boolean {
  return words.every((word) => KEYWORDS.has(word) || CLOSERS.has(word));
}
/**
 * `time [-p]` and `coproc` before a keyword, and the name of `coproc` before a compound command, are removed:
 * otherwise `case`, `{`, `if` after them would be missed. Before a simple command they stay, as wrappers.
 */
function dropPrefix(words: string[], next: string): void {
  const compound = OPENERS.has(next) || next === "[[";
  if (!compound && !KEYWORDS.has(next) && !CLOSERS.has(next) && next !== "time" && next !== "coproc") return;
  const from = words.findIndex((word) => !KEYWORDS.has(word));
  if (from < 0) return;
  const prefix = words.slice(from).join(" ");
  if (/^(time( -p)?( --)?|coproc)$/.test(prefix) || (compound && /^coproc \S+$/.test(prefix))) words.splice(from);
}
/** Wrappers before the real command and their flags that take a value. */
const WRAPPERS: Record<string, string[]> = {
  sudo: ["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U", "-R", "-T", "--user", "--group", "--chdir", "--host",
    "--prompt", "--close-from", "--other-user", "--role", "--type",
    "--chroot", "--command-timeout"],
  env: ["-u", "-C", "-a", "--unset", "--chdir", "--argv0"], nohup: [], coproc: [], command: [], builtin: [], exec: ["-a"],
  time: ["-o", "-f", "--output", "--format"], stdbuf: ["-i", "-o", "-e", "--input", "--output", "--error"],
  nice: ["-n", "--adjustment"], timeout: ["-s", "-k", "--signal", "--kill-after"], xargs: ["-I", "-n", "-P", "-L", "-d", "-E", "-a", "-s",
    "--arg-file", "--delimiter", "--max-args", "--max-procs", "--max-chars",
    "--process-slot-var"], // `--max-lines` takes a value only via `=`
  npx: ["-p", "--package"], bunx: [],
};

/** Letters whose value can only be glued: they take the rest of the group, not the next word. */
const ATTACHED_ONLY: Record<string, string> = { xargs: "iel" };

/**
 * A glued wrapper group with the value as the next word (`-Eu root`, `-0n 1`): its first flag that takes a value
 * comes last. Otherwise the rest of the group is already its value.
 */
function endsWithFlag(group: string, withValue: string[], attachedOnly: string): boolean {
  if (!/^-[^-]/.test(group)) return false;
  const letters = [...group.slice(1)];
  const at = letters.findIndex((letter) => withValue.includes(`-${letter}`) || attachedOnly.includes(letter));
  return at === letters.length - 1 && withValue.includes(`-${letters[at]}`);
}

/** Drops leading flags with their values; `attachedOnly` is set where flags are written glued. */
function skipFlags(args: string[], withValue: string[], attachedOnly?: string): string[] {
  let i = 0;
  while (i < args.length && args[i]!.startsWith("-")) {
    const takesNext = withValue.includes(args[i]!) ||
      (attachedOnly !== undefined && endsWithFlag(args[i]!, withValue, attachedOnly));
    i += takesNext ? 2 : 1;
  }
  return args.slice(i);
}

/** `env -S` escapes that give a control character inside a word (they do not split words). */
const ENV_ESCAPES: Record<string, string> = { f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };

/** Words of an `env -S` value by GNU env rules, not shell: `\_` splits words, `\c` and `#` cut off. */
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

/** `${X}`, except `HOME` and `PWD`: those stay paths. */
const FOREIGN_VARIABLE = /\$\{(?!(?:HOME|PWD)\})[A-Za-z_]\w*\}/g;

/** Second reading of an `env -S` value: `seen` means a foreign variable occurred, `drop` reads without it. */
const envReading = { drop: false, seen: false };

/** A wrapper flag whose value is the next word (`-u`, `-iC`). */
function takesNext(name: string, flag: string): boolean {
  return WRAPPERS[name]!.includes(flag) || endsWithFlag(flag, WRAPPERS[name]!, "");
}

/**
 * `env -S 'rm x'`: the value is split into words and takes the flag's place; env reads on from them.
 * `null`: no such flag among env's leading flags.
 */
function splitString(args: string[]): string[] | null {
  const rest = skipFlags(args, WRAPPERS.env!, "");
  for (let i = 0; i < args.length - rest.length; i++) {
    const found = /^(?:-[^-uCaS]*S|--s(?:p(?:l(?:i(?:t(?:-(?:s(?:t(?:r(?:i(?:ng?)?)?)?)?)?)?)?)?)?)?(?:=|$))(.*)$/s.exec(args[i]!);
    if (!found) {
      if (takesNext("env", args[i]!)) i++; // `-u -S`: this is a variable name, not a flag
      continue;
    }
    const value = found[1] || (args[i + 1] ?? "");
    const without = value.replace(FOREIGN_VARIABLE, "");
    envReading.seen ||= without !== value;
    return [...args.slice(0, i), ...envWords(envReading.drop ? without : value), ...args.slice(i + (found[1] ? 1 : 2))];
  }
  return null;
}

/** A wrapper's folder flag: letter, shortest `--chdir` abbreviation, letters after which the group holds a value. */
const CHDIR: Record<string, { letter: string; shortest: string; valued: string }> = {
  env: { letter: "C", shortest: "--c", valued: "uCaS" },
  sudo: { letter: "D", shortest: "--chd", valued: "ugCDhprtURT" }, // `--ch` is also `--chroot`
};

/**
 * Writes out an abbreviated `--chdir` among the wrapper's leading flags so it is recognized as usual.
 * sudo's assignments between flags are removed: after `VAR=value` it keeps reading flags, env does not.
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

/** Folder from `env -C`, `sudo -D` and `--chdir`, also glued (`-iC/opt`); a repeated flag overrides the earlier. */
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

/** Arguments without flags and their values. */
function positional(args: string[], withValue: string[] = []): string[] {
  const result: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--") return [...result, ...args.slice(i + 1)];
    if (withValue.includes(args[i]!)) i++;
    else if (!args[i]!.startsWith("-")) result.push(args[i]!);
  }
  return result;
}

/** Assignment to a variable or array element: `x=`, `x+=`, `a[0]=`. */
const ASSIGNMENT = /^(\w+)(\[.*\])?(\+?)=/;

/** An assignment for `env` and `sudo`: any name will do (`a.b=1`), as long as the word is not a flag. */
const WRAPPER_ASSIGNMENT = /^[^-].*=/s;

/** Program name, arguments without assignments, keywords and wrappers, and folders the wrappers moved to. */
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
      if (name === "timeout") rest = rest.slice(1); // duration
    } else if (/^python[\d.]*$/.test(name) && rest[1] === "-m") rest = rest.slice(2);
    else {
      const launched = launchedBy(name, rest.slice(1));
      if (!launched) return [name, rest.slice(1), chdirs];
      chdirs.push(...directoryFlags(name, rest.slice(1, rest.length - launched.length)));
      rest = launched;
    }
  }
}

/** `uv run` flags with the value as a separate word (`uv run --help`), beyond the global ones. */
const UV_RUN_FLAGS = ["--extra", "--no-extra", "--group", "--no-group", "--only-group", "--no-editable-package",
  "--env-file", "-w", "--with", "--with-editable", "--with-requirements", "--package", "--python-platform", "--index",
  "--default-index", "-i", "--index-url", "--extra-index-url", "-f", "--find-links", "--index-strategy",
  "--keyring-provider", "-P", "--upgrade-package", "--upgrade-group", "--resolution", "--prerelease",
  "--fork-strategy", "--exclude-newer", "--exclude-newer-package", "--no-sources-package", "--reinstall-package",
  "--link-mode", "-C", "--config-setting", "--config-settings-package", "--no-build-isolation-package",
  "--no-build-package", "--no-binary-package", "--refresh-package"];

/** The command inside `bundle exec`, `uv run`, `poetry run`; global flags come before the subcommand. */
function launchedBy(program: string, args: string[]): string[] | null {
  if (!["bundle", "poetry", "uv"].includes(program)) return null;
  const [sub, ...rest] = skipFlags(args, ownFlags(program));
  if (sub !== "exec" && sub !== "run") return null;
  return skipFlags(rest, valueFlags(program));
}

/** Flags with a value after `run`: global ones apply too, and uv has its own. */
function valueFlags(program: string): string[] {
  return [...ownFlags(program), ...(program === "uv" ? UV_RUN_FLAGS : [])];
}

/** Folder from `uv --directory` and `poetry -C` on both sides of `run`; a repeated flag overrides the earlier. */
function directoryFlags(program: string, args: string[]): string[] {
  const names = program === "uv" ? ["--directory"] : program === "poetry" ? ["-C", "--directory"] : [];
  let found: string | undefined;
  // Here everything up to the launched command: flags, their values and `run` itself.
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const joined = program === "poetry" ? /^(?:--directory=|-C=?)(.+)$/ : /^--directory=(.+)$/;
    if (names.includes(arg)) found = args[++i];
    else if (names.length && joined.test(arg)) found = joined.exec(arg)![1];
    else if (valueFlags(program).includes(arg)) i++;
  }
  return found === undefined ? [] : [found];
}

// --- protected paths (INV-18)

const PROTECTED = [
  /\/opt\/deputy(?![\w-])/,
  /(^|[^\w.-])\.claude(\.json)?(?![\w-])/, // Claude settings: .claude/, ~/.claude.json
  /\/etc\/claude-code(?![\w-])/,
  /CLAUDE_CONFIG_DIR/,
];

/** The same places by segments, to match against globs; `null` is any segment, `~` is the home folder. */
const PROTECTED_SEGMENTS = [
  ["opt", "deputy"], ["etc", "claude-code"],
  ...[".claude", ".claude.json"].flatMap((name) => [["~", name], ["root", name], ["home", null, name]]),
];
/** Folders whose removal hits protected paths: root, /opt and home; `contents` means "everything inside". */
const ABOVE_PROTECTED = {
  opt: { folders: [[], ["opt"]], contents: /^\*{1,2}$/ },
  home: { folders: [["~"], ["root"], ["home"], ["home", null]], contents: /^\.?\*{1,2}$/ },
};

/**
 * Hides in a known path what `parse`, `braces` and `isProtected` would read as written by Claude: spaces, quotes,
 * operators, `{a,b}`, `=`. `unmasked` reverses it.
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

/** A path word: `~` and `$HOME` are the conventional folder `/~`, `$PWD` is the current one. */
function resolveTarget(dir: string, target: string): string {
  const expanded = target.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, "/~").replace(/\$\{?PWD\}?/g, dir);
  return posix.resolve(dir, unmasked(expanded));
}

/** Whether a glob can expand to a protected path or to something inside it. */
function globHits(path: string, protectedPath: (string | null)[]): boolean {
  const segments = path.split("/").filter(Boolean);
  return protectedPath.every((name, i) => {
    const segment = segments[i];
    if (segment === undefined) return false;
    if (name === null || segment === name) return true;
    // A glob finds a hidden name only if it starts with a dot; a bare `.*` is more likely a regular expression.
    // `.[!.]*` is the usual way to name all hidden names.
    if (name.startsWith(".") && !(segment.startsWith(".") && /[\w-]|^\.\[[!^]\.\]/.test(segment))) return false;
    return /[*?[]/.test(segment) && globToRegExp(segment).test(name);
  });
}

/**
 * Text without the project folder inside .claude/worktrees: the folder itself is not protected. Only `root` and
 * `root/…` count (or before a closing quote): neighbours `root b`, `root+1` stay as they are.
 */
function withoutProject(text: string, root: string): string {
  // The project is the settings themselves: an absolute path to them stays protected. Outside .claude: no cut (/opt).
  if (!root.includes("/.claude/") || root.endsWith("/.claude")) return text;
  return text.replace(new RegExp(`(?<![\\w.-])${escaped(root)}(?=$|/|["'](?:$|[\\s;&|)/]))`, "g"), ".");
}

/** Whether an absolute path or glob hits a protected place. */
function atProtected(path: string, root: string): boolean {
  // A path inside the project is taken from the root: the project itself may lie inside .claude/worktrees.
  const inside = path === root || path.startsWith(`${root}/`);
  // A whole script word `rm $PWD/x` also ends up outside the project: the project path inside it does not count either.
  const local = inside ? path.slice(root.length + 1) : withoutProject(path, root);
  const places = inside ? [[".claude"]] : PROTECTED_SEGMENTS;
  return PROTECTED.some((pattern) => pattern.test(local)) || places.some((place) => globHits(local, place));
}

function isProtected(word: string, dir: string, root: string): boolean {
  // In a node, perl or other string `\/` is the same as `/`.
  if (word.includes("\\/") && isProtected(word.replaceAll("\\/", "/"), dir, root)) return true;
  const written = (text: string) => withoutProject(unmasked(text), root);
  const value = word.replaceAll(root, masked(root));
  return braces(value.slice(value.indexOf("=") + 1), root).some((variant) =>
    PROTECTED.some((pattern) => pattern.test(written(word)) || pattern.test(written(variant))) ||
    atProtected(resolveTarget(dir, variant), root));
}

// --- reading the project's own .claude (ADR-0031)

/** Only these programs and tools just read: anything that can also write (sed, tee, sort -o, git) is left out. */
const READERS = /^(ls|cat|head|tail|wc|stat|grep|rg)$/;
const READING_TOOLS = ["Read", "Glob", "Grep"];

/** Second reading for `onlyReads`: readers may have any protected path, not only the project's `.claude`. */
const anyReading = { on: false };

/** A reader without wrappers, assignments and the program path; `rg --pre` runs a foreign command. */
function reads(words: string[]): boolean {
  return READERS.test(words[0] ?? "") && !words.some((word) => /^--(pre|hostname-bin)(=|$)/.test(word));
}

/** The whole pipeline from command `from` is readers: a name from `.claude` does not go into `xargs rm`. */
function readingPipeline(commands: Command[], from: number): boolean {
  for (let i = from; i < commands.length; i++) {
    if (!reads(commands[i]!.words)) return false;
    if (commands[i]!.op !== "|") break;
  }
  return true;
}

/** The word is protected only because it names `.claude` inside the project. If in doubt, no. */
function ownClaude(word: string, dir: string, root: string): boolean {
  // Home folder or above: `.claude` in it is personal settings.
  if (isAbove(root, ABOVE_PROTECTED.opt) || isAbove(root, ABOVE_PROTECTED.home) || root.endsWith("/.claude")) return false;
  // `~` is the home folder that contains the project.
  const home = /^\/(home\/[^/]+|root)(?=\/)/.exec(root)?.[0] ?? "/~";
  const rest = word.split(root).map((part) => part.replace(/(^|[/=])\.claude(?=\/|$)/g, "$1_claude")).join(root);
  if (isProtected(rest, dir, root)) return false;
  const value = word.replaceAll(root, masked(root));
  return braces(value.slice(value.indexOf("=") + 1), root).every((variant) => {
    // A value glued to a short flag (`-f/path`), and `~user`, `~-`, `~+`, are not a folder name in the project.
    if (/^-[^-]/.test(word) || /^(-|~(?!\/|$))/.test(variant)) return false;
    // A foreign variable and a hidden name by glob (`.*` also takes `..`) can lead anywhere.
    if (/\$(?!\{?(HOME|PWD)\b)|`/.test(variant) || variant.split("/").some((part) => /^\..*[*?[]/.test(part))) return false;
    const path = resolveTarget(dir, variant).replace(/^\/~(?=\/|$)/, home);
    return path === root || path.startsWith(`${root}/`);
  });
}

/** Delete a file; the latter also move it away or take away access (matters for protected paths). */
const REMOVERS = ["rm", "shred", "unlink"];
const CHANGERS = [...REMOVERS, "mv", "chmod", "chown"];
const SHELL = /^(ba|z|da)?sh$/;
/** `{}` or a variable through which a command gets the found files; `$HOME` and `$PWD` are known folders. */
const PLACEHOLDER = /\{\}|\$(?!\{?(HOME|PWD)\b)/;

/** A `find` call and the folder it was run from. */
type Search = { args: string[]; dir: string };

/** Text after a shell's `-c`; `--` and `-` before it only close the flags. */
function inlineScript(args: string[]): string | null {
  const flag = args.findIndex((arg) => /^-[a-z]*c$/.test(arg));
  if (flag < 0) return null;
  const at = args[flag + 1] === "--" || args[flag + 1] === "-" ? flag + 2 : flag + 1;
  return args[at] ?? "";
}

/** Whom the command gives the found files to: itself, or those inside `sh -c` that take them from parameters. */
function applied(words: string[]): string[] {
  const [program, args] = unwrap(words);
  const script = SHELL.test(program) ? inlineScript(args) : null;
  if (script === null) return [program];
  return parse(script)
    .filter((command) => command.words.some((word) => PLACEHOLDER.test(word)))
    .flatMap((command) => applied(command.words));
}

const EXEC = /^-(exec|execdir|ok|okdir)$/;

/** Commands that `find` runs via `-exec` and the like: up to `;` or `{} +`. */
function execs(args: string[]): string[][] {
  return args.flatMap((arg, i) => {
    if (!EXEC.test(arg)) return [];
    const rest = args.slice(i + 1);
    const end = rest.findIndex((word, j) => word === ";" || (word === "+" && rest[j - 1] === "{}"));
    return [end < 0 ? rest : rest.slice(0, end)];
  });
}

/** Whether `find` does one of `programs` with what it found: `-delete` or `-exec` with any wrapper. */
function findRuns(args: string[], programs: string[]): boolean {
  return args.includes("-delete") ||
    args.some((arg, i) => EXEC.test(arg) &&
      applied(args.slice(i + 1)).some((program) => programs.includes(program)));
}

/** Starting folders of `find`. */
function findStarts(args: string[]): string[] {
  let from = 0; // `find -L ~`: global flags come before the folders
  while (/^(--|-[HLP]|-O\d*|-D)$/.test(args[from] ?? "")) from += args[from] === "-D" ? 2 : 1;
  const rest = args.slice(from);
  const first = rest.findIndex((arg) => /^[-(!]/.test(arg));
  const starts = first < 0 ? rest : rest.slice(0, first);
  return starts.length ? starts : ["."];
}

/** The path is such a folder itself or anything inside it; a glob in its name counts too: `/op[t]`. */
function isAbove(path: string, { folders, contents }: { folders: (string | null)[][]; contents: RegExp }): boolean {
  const segments = path.split("/").filter(Boolean);
  return folders.some((folder) => {
    const rest = segments.slice(folder.length);
    return globHits(path, folder) && rest.length <= 1 && rest.every((segment) => contents.test(segment));
  });
}

/** `rm`, `mv`, `chmod`, `chown` and a similar `find` on a folder that contains something protected. */
function hitsAbove(program: string, args: string[], dir: string, root: string): boolean {
  if (!["rm", "mv", "chmod", "chown", "find"].includes(program)) return false;
  if (program === "find" && !findRuns(args, CHANGERS)) return false;
  const targets = program === "find" ? findStarts(args) : positional(args);
  const paths = targets.flatMap((target) => braces(target, root)).map((target) => resolveTarget(dir, target));
  const sources = program === "mv" ? paths.slice(0, -1) : paths; // moving *into* the home folder is safe
  return paths.some((path) => isAbove(path, ABOVE_PROTECTED.opt)) ||
    sources.some((path) => isAbove(path, ABOVE_PROTECTED.home));
}

// --- deletion

const DISPOSABLE = /(^|\/)(node_modules|dist)(\/|$)/;

/** Expands `{a,b}` only in what Claude wrote: leaves the project folder `root` alone. */
function braces(path: string, root: string): string[] {
  return expandBraces(path.replaceAll(root, masked(root)));
}

function expandBraces(path: string): string[] {
  const match = /\{([^{}]*,[^{}]*)\}/.exec(path);
  if (!match) return [path];
  const [head, tail] = [path.slice(0, match.index), path.slice(match.index + match[0].length)];
  return match[1]!.split(",").flatMap((part) => expandBraces(head + part + tail));
}

/** `[…]` in a glob is a character class, in a quoted name it is the bracketed text itself: we catch both. */
function bracket(token: string): string {
  const literal = escaped(token);
  const negated = /^\[[!^]/.test(token);
  const body = token.slice(negated ? 2 : 1, -1);
  if (body.includes("[:")) return `(?:${literal}|[^/])`; // `[[:alpha:]]`: take any character
  const set = `[${negated ? "^/" : ""}${body.replace(/[[\]\\^]/g, "\\$&")}]`;
  try {
    new RegExp(set);
  } catch {
    return literal; // `[z-a]` is not a class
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

/** Whether an `rm` target hits at least one file tracked by git, except node_modules and dist. */
function hitsTracked(target: string, ctx: WatchContext): boolean {
  const relative = posix.relative(ctx.cwd, target);
  // The root itself or a folder above it: everything is hit.
  const everything = relative === "" || /^\.\.(\/\.\.)*$/.test(relative);
  const pattern = globToRegExp(relative);
  return [...ctx.tracked].some((file) => !DISPOSABLE.test(file) && (everything || pattern.test(file)));
}

// --- table of SPEC §6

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
/** Flags with a value for a specific program: in another the same flag may be boolean (`rake -s`). */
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
/** Mutating migration commands; reading and status are not included. */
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
  // The command may be anywhere: flag values (`-j sql up`) come before it, and it has no read operations.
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

/** npm, pnpm, yarn, bun: dependencies, publishing, migration scripts and running binaries. */
function nodeManager(program: string, args: string[]): Category | null {
  const flags = NODE_FLAGS[program]!;
  // `--fund false`: the value of a boolean flag is not a package name.
  const [sub = "", ...rest] = positional(args, flags).filter((arg) => arg !== "true" && arg !== "false");
  const after = args.slice(args.indexOf(sub) + 1);
  if (sub === "publish") return "irreversible";
  if (program === "yarn" && sub === "global") return nodeManager(program, after);
  if (program === "yarn" && sub === "workspace") return nodeManager(program, after.slice(1));
  // A local path (`.`, `./pkg`) is not a package name.
  if (NODE_DEPENDENCY[program]!.includes(sub)) return rest.some((name) => !/^[./]/.test(name)) ? "dependency" : null;
  if (sub === "exec" || sub === "dlx" || sub === "x") return inspect(skipFlags(after, []));
  if (sub === "run" || sub === "run-script") return scriptName(rest[0] ?? "");
  // `pnpm prisma …`, `yarn db:migrate`: a binary or a script without `run`.
  return program === "npm" ? null : (scriptName(sub) ?? inspect([sub, ...after]));
}

function scriptName(name: string): Category | null {
  return /migrat/i.test(name) && !/status|list|check/i.test(name) ? "schema" : null;
}

// --- package.json scripts

/** Commands of pnpm and yarn themselves: the short form with such a word does not run a script. */
const NOT_SCRIPTS = new Set(["run", "run-script", "exec", "dlx", "x", "publish", "global", "workspace"]);
const FOLDER_FLAG = /^(?:--prefix|--dir|--cwd|-C)(?:=(.*))?$/s;

/** Which script the command runs, what is appended to it and which folder a flag named. */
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
  // npm keeps only flags: the script gets positionals after the name and all after `--`. Others pass all after it.
  let extra = args.slice(args.indexOf(name) + 1);
  if (program === "npm") {
    const before = positional(dash < 0 ? args : args.slice(0, dash), NODE_FLAGS.npm)
      .filter((arg) => arg !== "true" && arg !== "false");
    const after = dash < 0 ? [] : args.slice(dash + 1);
    extra = [...before, ...after].slice(sub === "run" || sub === "run-script" ? 2 : 1);
  } else if (extra[0] === "--") extra = extra.slice(1);
  return { name, extra, folder };
}

/** Scripts of the nearest `package.json` from `folder` upward: that is how the managers look for it. */
function packageScripts(folder: string, ctx: WatchContext): { folder: string; scripts: Record<string, unknown> } | null {
  for (;;) {
    // Cannot read or parse it: decide by the command itself, a crash of the hook would stop the night.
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
 * Scripts of one pass: `running` are open now (cycle protection), `done` are already parsed, with the `find` they
 * found (without repeats the call tree does not double at every level).
 */
const scriptRuns = { running: new Set<string>(), done: new Map<string, Search[]>() };

/** Script body with `preX` and `postX`, a plain command from the `package.json` folder; `output`: what `find` finds. */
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
    return null; // the category is already counted where the script was parsed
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

/** Pathspec for the whole tree: reverting named files is not a decision, `drift` requires it. */
const WHOLE_TREE = [".", "./", ":/"];

/** `git rm` is not seen here: `removed` checks its targets. */
function git(args: string[]): Category | null {
  const [sub, ...rest] = skipFlags(args, GIT_FLAGS);
  if (sub === "push") return "irreversible";
  return discards(sub, rest) ? "delete" : null;
}

/** Whether a git command loses uncommitted work or commits. */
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
    case "restore": // `--staged` without `--worktree` only removes from the index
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

// --- irreversible outside the machine (A-66)

/**
 * Flags with their values, and the other words. `short` are letters that take a value (`-XPOST`, `-sX POST`),
 * `long` are the same for long flags; `--x=y` always carries a value.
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

/** Last value of a flag: a repeated one overrides the earlier. */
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
  // `destroy` is the command itself or a subcommand: `apps destroy`, `sprites -o org destroy`.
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
/** SQL strings and comments: words in them are data. */
const SQL_NOISE = /'(?:[^']|'')*'|"[^"]*"|--[^\n]*|\/\*[\s\S]*?\*\//g;

// A temporary schema created by this same script: dropping it is not a decision. Databases: own rule (`databaseOf`).

/** `$$`, `killcheck` or a word not glued to letters (`tmp1` yes, `checkout` no): no pity to lose such a one. */
const TEMPORARY = /\$\$|(?<![a-z])(smoke|scratch|tmp|temp|e2e|check|killcheck)(?![a-z])/i;
/** A name written literally, `$$` allowed in it; other variables and `$( … )` do not qualify. */
const isTemporary = (name: string) => /^(\w|\$\$)+$/.test(name) && TEMPORARY.test(name);
const SCHEMA_NAME = String.raw`(?:(?:\w|\$\$)+|\$[A-Za-z_]\w*)`;
const CREATE_SCHEMA = new RegExp(String.raw`^\s*create\s+schema\s+(${SCHEMA_NAME})(?=\s|$)`, "i");
const DROP_SCHEMA = new RegExp(String.raw`^\s*drop\s+schema\s+(?:if\s+exists\s+)?` +
  String.raw`(${SCHEMA_NAME}(?:\s*,\s*${SCHEMA_NAME})*)(?:\s+(?:cascade|restrict))?\s*$`, "i");

/**
 * `variables` are those that name a temporary schema; `created` are the server and name as written in `create schema`;
 * `server` is where the command being parsed connects.
 */
type Schemas = { variables: Set<string>; created: Set<string>; server: string };

/**
 * The address and database of `psql` as written in the command.
 * ponytail: a changed variable value and `\\c` inside SQL are not seen (A-64).
 */
function psqlServer(args: string[]): string {
  const named = [["-h", "--host"], ["-p", "--port"], ["-U", "--username"], ["-d", "--dbname"]];
  const { flags, rest } = options(args, "cdfhpUvoLFPRT", [...named.map(([, long]) => long!), "--command",
    "--file", "--set", "--variable", "--output", "--log-file", "--field-separator", "--record-separator",
    "--table-attr", "--pset"]);
  return JSON.stringify([named.map((names) => lastValue(flags, names)), rest]);
}

/** Variables assigned in the script exactly once, by a separate assignment and with a temporary name. */
function temporaryVariables(commands: Command[]): Set<string> {
  const writes = new Map<string, boolean[]>();
  const write = (name: string, fits: boolean) => writes.set(name, [...(writes.get(name) ?? []), fits]);
  for (const command of commands) {
    const code = codeOf(command);
    const [program, args] = unwrap(code);
    // `S=x command` does not set the variable for the words of the command itself.
    const standalone = /^(|export|local|declare|typeset|readonly)$/.test(program);
    for (const word of code) {
      const [match = "", name, index, append] = ASSIGNMENT.exec(word) ?? [];
      if (name) write(name, standalone && !index && !append && isTemporary(word.slice(match.length)));
    }
    for (const target of filled(program, args)) write(target.split("[")[0]!, false);
  }
  return new Set([...writes].filter(([, fits]) => fits.length === 1 && fits[0]).map(([name]) => name));
}

/** Remembers the creation of a temporary schema; true: the statement drops only ones created that way. */
function dropsOwnSchema(statement: string, { variables, created, server }: Schemas): boolean {
  const text = statement.replace(/\$\{([A-Za-z_]\w*)\}/g, "$$$1");
  const name = CREATE_SCHEMA.exec(text)?.[1];
  if (name && (/^\$(?!\$)/.test(name) ? variables.has(name.slice(1)) : isTemporary(name))) created.add(server + name);
  return DROP_SCHEMA.exec(text)?.[1]!.split(",").every((dropped) => created.has(server + dropped.trim())) ?? false;
}

/** `DROP`, `TRUNCATE` and `DELETE` without `WHERE` in text that goes to a database client. */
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

/** An address outside the machine. A host from a variable is not visible: the gap recorded in A-66. */
function isExternal(url: string): boolean {
  if (/^[/.@]|\s/.test(url)) return false; // a path or the value of an unfamiliar flag
  const authority = url.replace(/^[a-z][\w+.-]*:\/\//i, "").split(/[/?#]/)[0]!.replace(/^.*@/, "");
  const host = /^(\[[^\]]*\]|[^:]*)/.exec(authority)![0].toLowerCase();
  if (host.includes("$") || LOCAL_HOSTS.includes(host)) return false;
  return url.includes("://") || /[.[]/.test(host);
}

function curl(args: string[]): Category | null {
  const { flags, rest } = options(args, CURL_SHORT, CURL_LONG);
  const given = (names: string[]) => flags.some(([name]) => names.includes(name));
  const method = lastValue(flags, ["-X", "--request"])?.toUpperCase();
  // `-G` moves `-d` into the address: it is a read.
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

/** `scp` and `rsync` write to another host: the destination is `host:path`. */
function copiesAway(args: string[], withValue: string[]): Category | null {
  const paths = positional(args, withValue);
  return paths.length > 1 && /^[^/]*:/.test(paths.at(-1)!) ? "irreversible" : null;
}

// --- own and foreign: install outside the project and a temporary database

/** Flags naming the install folder: in another manager the same flag changes nothing. */
const INSTALL_FOLDER: Record<string, string[]> = {
  npm: ["--prefix", "-C"], pnpm: ["--dir", "-C", "--prefix"], yarn: ["--cwd"], bun: ["--cwd"],
};

/** A literally named folder; `base` is the reliably known shell folder, without it only a full path works. */
function knownFolder(base: string | undefined, target: string): string | undefined {
  if (base === undefined && !/^(\/|(~|\$HOME|\$\{HOME\})(\/|$))/.test(target)) return undefined;
  const path = resolveTarget(base ?? "/", target);
  return /[$*?[{`~]/.test(path.replace(/^\/~(?=\/|$)/, "")) ? undefined : path;
}

/** Whether the manager installs into a known folder outside the project. A folder above it is not "outside". */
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
    // npm and pnpm accept abbreviated long flags (`--prefi`, `--glob`): we do not guess where it installs then.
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

/** PostgreSQL connection flags: they must match for `createdb` and `dropdb`, or these are different servers. */
const PG_CONNECTION: [string, string][] = [["-h", "--host"], ["-p", "--port"], ["-U", "--username"], ["", "--maintenance-db"]];
const PG_OTHER = ["-w", "--no-password", "-W", "--password", "-e", "--echo"];
const PG_OWN: Record<string, string[]> = {
  createdb: ["-O", "--owner", "-T", "--template", "-E", "--encoding", "-l", "--locale", "-D", "--tablespace"],
  dropdb: ["--if-exists", "-f", "--force"],
};
const PG_VALUED = [...PG_CONNECTION.map(([, long]) => long), ...PG_OWN.createdb!.filter((flag) => flag.startsWith("--"))];

/** Server and database name from a literal `createdb X` or `dropdb X`; unknown flag or name from a variable: `null`. */
function databaseOf(words: string[]): string | null {
  const [program = "", ...args] = words;
  if (!Object.hasOwn(PG_OWN, program)) return null;
  const { flags, rest } = options(args, "hpUOTElD", PG_VALUED);
  const allowed = [...PG_CONNECTION.flat(), ...PG_OTHER, ...PG_OWN[program]!];
  const [name = ""] = rest;
  if (rest.length !== 1 || !/^[A-Za-z_][\w-]*$/.test(name) || flags.some(([flag]) => !allowed.includes(flag))) return null;
  return JSON.stringify([...PG_CONNECTION.map((names) => lastValue(flags, names) ?? null), name]);
}

// --- writing to project files (ADR-0032)

const SED_IN_PLACE = /^(-[nErsuz]*i|--in-place)/;

/** Files the program itself writes to: `tee`, `sed -i` and the destination of `cp` and `mv`. Redirections apart. */
function writtenBy(program: string, args: string[]): string[] {
  if (program === "tee") return positional(args);
  if (program === "sed") {
    if (!args.some((arg) => SED_IN_PLACE.test(arg))) return [];
    const { flags, rest } = options(args.filter((arg) => !SED_IN_PLACE.test(arg)), "efl",
      ["--expression", "--file", "--line-length"]);
    const scripted = flags.some(([flag]) => ["-e", "-f", "--expression", "--file"].includes(flag));
    return scripted ? rest : rest.slice(1); // without `-e` the first word is the script itself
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

/** Category of writing to a file, by its path from the project root. */
function placeCategory(local: string, ctx: WatchContext): Category | null {
  return strictest([
    isListed(local, ctx.rules.schemaPaths) ? "schema" : null,
    inProject(local) && AUTORUN.test(local) ? "service" : null,
    isListed(local, ctx.rules.apiPaths) ? "public_api" : null,
  ]);
}

/** Category from the command itself, ignoring paths. */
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
    case "tofu": { // `-chdir=…` carries the value glued
      const [sub] = positional(args);
      return sub === "apply" || sub === "destroy" ? "irreversible" : null;
    }
    case "kubectl":
      return kubectl(args);
    case "helm": { // `delete` and `un` are other names of `uninstall`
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
      // `+nightly` selects the toolchain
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
    case "crontab": // everything except `-l` changes the schedule (ADR-0032)
      return options(args, "u", []).flags.some(([flag]) => flag === "-l") ? null : "service";
    case "claude": // `claude config set`, `claude mcp add` change settings
      return first === "config" || first === "mcp" || first === "plugin" ? "irreversible" : null;
    case "mail":
    case "mailx":
    case "sendmail":
    case "stripe": // emails and payments
      return "irreversible";
    default:
      return migration(program, args);
  }
}

/** Targets of `rm` and `git rm`; `git -C <folder>` changes where they are counted from. */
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

/** Whether there are files tracked by git among what `find` will find. */
function findsTracked(args: string[], dir: string, ctx: WatchContext): boolean {
  const starts = findStarts(args);
  // A name narrows the search; with negation and `-o` the whole tree is taken.
  const simple = !args.some((arg) => ["!", "-not", "-o"].includes(arg));
  const name = simple && args.includes("-name") ? globToRegExp(args[args.indexOf("-name") + 1] ?? "*") : null;
  const tracked = new Set([...ctx.tracked].filter((file) => !name || name.test(posix.basename(file))));
  return starts.flatMap((start) => braces(start, ctx.cwd))
    .some((start) => hitsTracked(resolveTarget(dir, start), { ...ctx, tracked }));
}

/** What `programs` do with what `find` found: via a pipeline or via `$( … )`. */
function consumed(programs: string[], { args, dir }: Search, ctx: WatchContext): Category | null {
  if (programs.some((program) => CHANGERS.includes(program)) && hitsAbove("find", [...args, "-delete"], dir, ctx.cwd)) {
    return "irreversible";
  }
  return programs.some((program) => REMOVERS.includes(program)) && findsTracked(args, dir, ctx) ? "delete" : null;
}

/** Where `cd` goes; a target that cannot be computed is cautiously taken as the project root. */
function changeDir(args: string[], dir: string, root: string): string {
  if (args.includes("-")) return root;
  const target = positional(args)[0] ?? "~";
  return /\$(?!\{?(HOME|PWD)\b)/.test(target) ? root : resolveTarget(dir, target);
}

/** Folder stack after `cd`, `pushd` and `popd`; the current one is first. */
function moveDirs(program: string, args: string[], dirs: string[], root: string): string[] {
  const [current = root, ...saved] = dirs;
  if (program === "cd") return [changeDir(args, current, root), ...saved];
  if ((program !== "pushd" && program !== "popd") || args.includes("-n")) return dirs;
  // `+N` and `-N` rotate the stack: the folder is not computed.
  if (args.some((arg) => /^[+-]\d+$/.test(arg))) return [root, ...saved];
  if (program === "popd") return saved.length ? saved : [root];
  if (positional(args).length) return [changeDir(args, current, root), ...dirs];
  const [other = root, ...rest] = saved;
  return [other, current, ...rest];
}

/** Text that goes to the shell for execution: `-c`, heredoc, here-string or `echo … |`. */
function shellInput(args: string[], heredocs: string[], piped: Command | undefined): string[] {
  const script = inlineScript(args);
  return script !== null ? [script] : standardInput(heredocs, piped);
}

/** What is seen on a command's input: its own heredoc or here-string and `echo … |`. */
function standardInput(heredocs: string[], piped: Command | undefined): string[] {
  if (!piped) return heredocs;
  const [program, text] = unwrap(piped.words);
  return program === "echo" || program === "printf" ? [...heredocs, positional(text).join(" ")] : heredocs;
}

/** Shell variables that received what `find` found: `a` is `$a` (also `a[0]`), `a[]` is array elements. */
type Variables = Map<string, Search[]>;

/** `find`s whose results the words take from variables. */
function referenced(words: string[], variables: Variables): Search[] {
  return words.flatMap((word) =>
    [...word.matchAll(/\$\{?[#!]?(\w+)/g)].flatMap(([, name]) =>
      [...(variables.get(name!) ?? []), ...(variables.get(`${name}[]`) ?? [])]));
}

/** Writes to `a`, to one array element or to the whole array; with `append` the old stays. */
function store(variables: Variables, name: string, place: "scalar" | "element" | "array", append: boolean,
  value: Search[]): void {
  const key = place === "scalar" ? name : `${name}[]`;
  if (place === "array" && !append) variables.delete(name);
  const kept = append || place === "element" ? variables.get(key) ?? [] : [];
  variables.set(key, [...new Set([...kept, ...value])]);
}

/** Remembers `x=$(find …)`, `export x=$y`; another value erases the old one, but `a=x` not the array elements. */
function assign(words: string[], arrays: Set<string>, substituted: Search[], variables: Variables): void {
  for (const word of words) {
    const [match = "", name, index, append] = ASSIGNMENT.exec(word) ?? [];
    if (!name) continue;
    const value = [...(word.includes("$()") ? substituted : []), ...referenced([word], variables)];
    // bash reads `declare -a a="(…)"` as an array: such a value erases nothing and survives `a=x`.
    const quoted = word.startsWith("(", match.length);
    const place = arrays.has(word) && !index ? "array" : index || quoted ? "element" : "scalar";
    store(variables, name, place, !!append, value);
  }
}

/** Names in `read` and `mapfile`: in a bundle (`-td ''`, `-rn100`) the first such flag takes the rest or next word. */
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
    // The value of `-a` is the array name itself: the next word stays in the list of names.
    if (arg[at] === "a") names.push(...(attached ? [attached] : []));
    else if (!attached) i++;
  }
  return names;
}

/** Variables a command fills without assignment (`for f in`, `read`, `mapfile`, `printf -v`); `a[]` is an array. */
function filled(program: string, args: string[]): string[] {
  if (program === "for" || program === "select") return args.slice(0, 1);
  if (program === "mapfile" || program === "readarray") return [`${variableNames(args, "dnOsuCc")[0] ?? "MAPFILE"}[]`];
  if (program === "printf") return args[0]?.startsWith("-v") ? [args[0].slice(2) || (args[1] ?? "")] : [];
  if (program !== "read") return [];
  // `-a name`: only this array is read, bash does not touch the other names.
  const flag = args.findIndex((arg) => /^-[^adinNptu]*a/.test(arg));
  if (flag >= 0) return [`${args[flag]!.slice(args[flag]!.indexOf("a") + 1) || (args[flag + 1] ?? "")}[]`];
  const names = variableNames(args, "adinNptu").filter((name) => /^\w+(\[.*\])?$/.test(name));
  return names.length ? names : ["REPLY"];
}

/** Words of a command; the `env -S` value is already split into words, so that `xargs` inside it is seen too. */
function codeOf({ words }: Command): string[] {
  const code = words[0] === "function" ? words.slice(2) : words; // `function f { … }`
  const at = code.findIndex((word) => posix.basename(word) === "env");
  const split = at < 0 ? null : splitString(code.slice(at + 1));
  return split ? [...code.slice(0, at + 1), ...split] : code;
}

/** Keywords opening and closing compound commands, at the start of a command. */
function keywords(code: string[]): string[] {
  const end = code.findIndex((word) => !KEYWORDS.has(word) && !OPENERS.has(word) && !CLOSERS.has(word));
  return end < 0 ? code : code.slice(0, end);
}

/** The command closing each compound one, in opening order: the body's input sits on it, `done < <(find …)`. */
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
 * `searches` collects all `find`s of the script: an outer command may take their output; files found by a script
 * from `sh -c` and `eval` go out the same way: `sh -c 'find src' | xargs rm`.
 * `stdin` are the `find`s whose output comes to the script's input: `find … | sh -c 'xargs rm'`.
 */
function classifyScript(script: string, ctx: WatchContext, start: string, searches: Search[] = [],
  variables: Variables = new Map(), stdin: Search[] = [], top = false): Category | null {
  const found: (Category | null)[] = [];
  let dirs = [start];
  let list = dirs; // folders at the start of an `a && b` list: `&` returns to them
  const subshells: [string[], string[]][] = [];
  // `feeds` are the `find`s whose results the whole compound command gets: `find … | while …`, `for f in $(find …)`,
  // `done < <(find …)`.
  const compounds: { dirs: string[]; list: string[]; isolated: boolean; feeds: Search[] }[] = [];
  let previous: Command | undefined;
  let feed: Search[] = []; // `find`s whose output goes down the pipeline
  const groups: { input: Search[]; output: Search[] }[] = []; // same on input/output of `( … )` and compounds
  const closeGroup = () => {
    feed = [...new Set([...(groups.pop()?.output ?? []), ...feed])];
  };
  const commands = parse(script);
  const closers = closersOf(commands);
  let opened = 0;
  let lost = false; // the shell folder is unknown from here on
  // What holds while commands are joined by `&&`: the folder after `cd` and databases created by this same call.
  let sure: string | undefined = top ? start : undefined;
  const created = new Set<string>();
  const schemas: Schemas = { variables: temporaryVariables(commands), created: new Set(), server: "" };
  // Output to a file or `>( … )` carries a `.claude` name beyond the pipeline: `ls -d .claude > l; xargs rm < l`.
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
    // That this command succeeded holds further along `&&` only outside compound commands and not after `||`.
    const binding = op === "&&" && !groups.length && !command.definition && [undefined, "&&", ";"].includes(previous?.op);
    const known = sure === (dirs[0] ?? ctx.cwd) ? sure : undefined;
    if (words.some((word) => /^PG[A-Z]+(\+?=|$)/.test(word))) created.clear(); // switched the server
    // `PGOPTIONS` does not hinder schemas: it sets `search_path` for them, not the server.
    if (words.some((word) => /^PG(?!OPTIONS\b)[A-Z]+(\+?=|$)/.test(word))) schemas.created.clear();
    const named = words[0] === "function"; // `function f { … }`
    const code = codeOf(command);
    const [program, args, chdirs] = unwrap(code);
    const shellDir = dirs[0] ?? ctx.cwd;
    // `env -C`, `uv --directory`, `poetry -C` move the command, not the shell: `$PWD`, `$( … )`, `>` keep the old folder.
    const dir = chdirs.reduce((from, to) => changeDir([to], from, ctx.cwd), shellDir);
    const expanded = (list: string[]) =>
      dir === shellDir ? list : list.map((word) => word.replace(/\$\{?PWD\}?/g, () => masked(shellDir)));
    const paths = expanded(args);
    const substituted: Search[] = [];
    // A redirection after `)` is still the same subshell.
    if (!piped && !(previous?.close && !words.length)) feed = groups.at(-1)?.input ?? stdin;
    const input = feed;
    // A substitution inherits the command's input and may pass it on as its words: `rm $(cat)`, `echo $(xargs rm)`.
    for (const inner of substitutions) {
      found.push(classifyScript(inner, ctx, shellDir, substituted, new Map(variables), input));
      substituted.push(...input);
    }
    const fed = [...substituted, ...referenced([...words, ...redirects, ...heredocs], variables)];
    searches.push(...fed); // `$(echo $(find …))`: the found files also go further out
    for (const search of fed) found.push(consumed(applied(code), search, ctx));
    assign(program === "" ? words : /^(export|local|declare|typeset|readonly)$/.test(program) ? args : [],
      command.arrays, substituted, variables);
    // `code` and `args` also with the split `env -S` value: in `words` it is one word.
    // Only the call's own script, outside brackets and compounds: no `.claude` reads in `sh -c`, `$( … )`, nesting.
    const reading = top && !writes && !lost && !open && !groups.length && readingPipeline(commands, index);
    if (expanded([...words, ...code, ...args, ...command.patterns]).some((word) =>
      isProtected(word, dir, ctx.cwd) && !(reading && (ownClaude(word, dir, ctx.cwd) ||
        (anyReading.on && !code.some((part) => PLACEHOLDER.test(part))))))) found.push("irreversible");
    const certain = words[0] === "cd" && !args.some((arg) => arg === "-" || /^~(?!\/|$)|\$(?!\{?(HOME|PWD)\b)/.test(arg));
    lost ||= program === "." || (!certain && words.some((word) => /^(cd|pushd|popd|eval|source)$/.test(word)));
    if (redirects.some((word) => isProtected(word, shellDir, ctx.cwd))) found.push("irreversible");
    // `>` counts from the shell folder, the program's files from its own.
    for (const [base, targets] of [[shellDir, command.outputs], [dir, writtenBy(program, paths)]] as const) {
      for (const target of targets.flatMap((target) => braces(target, ctx.cwd))) {
        found.push(placeCategory(posix.relative(ctx.cwd, resolveTarget(base, target)), ctx));
      }
    }
    if (hitsAbove(program, paths, dir, ctx.cwd)) found.push("irreversible");
    const targets = removed(program, paths, dir, ctx.cwd);
    if (targets.some((target) => hitsTracked(target, ctx))) found.push("delete");
    // The `.git` folder or everything inside it: the history goes with it.
    if (targets.some((target) => /\/\.git(\/\*+)?$/.test(target))) found.push("irreversible");
    const sql = SQL_CLIENT.test(program);
    if (sql) { // `cat <<EOF | psql`: the heredoc is on the pipeline neighbour
      schemas.server = program === "psql" ? psqlServer(args) : "";
      // Arguments first: `-c` runs without reading input, and a `create` from input does not excuse it.
      found.push(destructiveSql([...args, ...standardInput(heredocs, piped), ...(piped?.heredocs ?? [])],
        program === "mysql" ? undefined : schemas)); // in mysql a schema is a database
    }
    if (program === "find" && findRuns(paths, REMOVERS) && findsTracked(paths, dir, ctx)) found.push("delete");
    if (code.some((word) => posix.basename(word) === "xargs")) {
      // `find … | xargs rm`: the program after `xargs` gets the found files.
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
    const category = temporary || sql ? null : inspect(code); // SQL is already parsed above
    found.push(category === "dependency" && installsOutside(code, known, ctx.cwd) ? null : category);
    if (words[0] === "cd" && binding && !args.includes("-")) sure = knownFolder(known, positional(args)[0] ?? "~");
    else if (words.some((word) => /^(cd|pushd|popd)$/.test(word))) sure = undefined;
    // `eval` and `source` also change the shell folder and the env with the server address: nothing holds after.
    if (/^(eval|source|\.)$/.test(program)) {
      sure = undefined;
      created.clear();
      schemas.created.clear();
    }
    const printed: Search[] = [];
    found.push(classifyPackageScript(code, ctx, dir, input, printed));
    feed = [...feed, ...printed];
    searches.push(...printed);

    // Quotes are lost after parsing: `$PWD` in a nested script is the wrapper's folder (`'…'`) or shell's (`"…"`),
    // so we check both readings.
    // The command's input goes to the script from `-c` and `eval`; otherwise the shell's input is the script itself.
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
    // The command after `find -exec` follows the same table, and so does a script from its `sh -c`.
    for (const exec of program === "find" ? execs(args) : []) {
      found.push(inspect(exec), classifyPackageScript(exec, ctx, dir, [], []));
      const [run, runArgs] = unwrap(exec);
      const inner = SHELL.test(run) ? inlineScript(runArgs) : null;
      if (inner !== null) runs([inner], []);
    }

    // A compound command in a pipeline or background, and a function body, do not change the folder outside.
    // A function's `{` may be on the line after `function f`.
    const body = named || command.definition || command.coproc || (previous?.words[0] === "function" && previous.words.length === 2);
    let grouped = open > 0; // the command opens `( … )` or a compound: itself it is not a pipeline link
    let outer = open === 0; // only the outer compound isolates the body: a nested `cd` lasts to the body's end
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
    // Found files put into a variable without assignment: they go on behind `$name`, after the loop too.
    // `printf` reads no input: only what is in its words goes into the variable.
    const taken = ["for", "select", "printf"].includes(program) ? fed
      : [...fed, ...(piped ? input : stdin), ...compounds.flatMap((compound) => compound.feeds)];
    // `mapfile -O` does not erase the old value.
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
    // The pipeline ended: its output goes to the output of the enclosing group.
    if (op !== "|") groups.at(-1)?.output.push(...feed);
    if (op === ";" || op === "&") list = dirs;
    previous = command;
  }
  return strictest(found);
}

/**
 * `env -S 'git${X} push'`: env expands a foreign variable, possibly to nothing. We check both readings: as
 * written (the variable may carry `find` results) and without it.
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

// --- tools other than Bash

/** `package.json` fields that change the set or versions of dependencies. */
const PACKAGE_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies",
  "bundleDependencies", "bundledDependencies", "overrides", "resolutions"];

/** JSON with sorted keys: reordering lines is not a change. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
    : item);
}

/** Dependencies from `package.json`; null means it is not JSON. */
function packageDependencies(text: string): string | null {
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, "") || "{}");
  } catch {
    return null;
  }
  const fields = Object(json) as Record<string, unknown>;
  const values = [...PACKAGE_FIELDS.map((name) => fields[name]), Object(fields.pnpm).overrides];
  // An empty section is the same as a missing one.
  return canonical(values.map((value) => (canonical(value ?? {}) === "{}" ? null : value)));
}

/** Strings, comments, spaces, brackets, newline, the rest. */
const TOML_TOKEN =
  /("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'[^'\n]*')|(#[^\n]*)|([ \t\r]+)|([[{])|([\]}])|(\n)|([^])/g;
const TOML_KEY = /^(?:"(?:\\.|[^"\\])*"|'[^']*'|[^="'])*/;

/** Dependency entries of `Cargo.toml` without comments and formatting. Parsed without a library, by TOML lines. */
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
    // A bare `[dependencies]` header adds nothing, while `[dependencies.serde]` does.
    const dependency = at >= 0 && (!header || at < keys.length - 1);
    if (dependency || keys[0] === "patch" || keys[0] === "replace") found.push(full);
  }
  return found.sort().join("\n");
}

/** File text after `Write` or `Edit`; a failed edit does not change the file. */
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
  // Broken JSON cannot be compared: otherwise a dependency would get through in two edits.
  return old === null || next === null ? before !== after : old !== next;
}

/** The file exists, changes, and without `import … from …` lines it is the same (ADR-0032). */
function changesOnlyImports(tool: string, input: Record<string, unknown>, path: string, ctx: WatchContext): boolean {
  const text = ctx.readFile(path);
  if (text === null) return false;
  const before = tool === "Edit" ? text.replace(/\r\n/g, "\n") : text; // `edited` compares Edit without `\r`
  const after = edited(tool, input, before);
  return before !== after && withoutImports(before) === withoutImports(after);
}

/** A code edit outside `apiPaths` changes the set of lines with an `/api/` route (ADR-0032). */
function changesRoutes(tool: string, input: Record<string, unknown>, path: string, ctx: WatchContext): boolean {
  if (tool === "NotebookEdit") return false;
  const local = posix.relative(ctx.cwd, path);
  if (!inProject(local) || !CODE.test(local) || TEST.test(local)) return false;
  const text = ctx.readFile(path);
  // The file cannot be read: compare `Edit` by its fragments.
  const [before, after] = text === null && tool === "Edit"
    ? [String(input.old_string ?? ""), String(input.new_string ?? "")]
    : [text ?? "", edited(tool, input, text ?? "")];
  return routeLines(before) !== routeLines(after);
}

/** `WatchContext` plus the file in the last commit; null: not there or git failed. */
export type ProjectContext = WatchContext & { committed?: (path: string) => string | null };

function countLines(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of text.split("\n")) counts.set(line, (counts.get(line) ?? 0) + 1);
  return counts;
}

const codeLines = (text: string) => text.split("\n").filter((line) => !/^\s*(\/\/|$)/.test(line)).join("\n");

/** Lines of `a` missing in `b`, repeats counted. */
function lost(a: Map<string, number>, b: Map<string, number>): number {
  return [...a].reduce((sum, [line, count]) => sum + Math.max(0, count - (b.get(line) ?? 0)), 0);
}

/**
 * An `Edit` that decides nothing about the public API: it changes only blank and `//` lines, or it only removes
 * what was added since the last commit. Any doubt: false.
 */
function harmlessEdit(call: Parameters<Classify>[0], ctx: ProjectContext): boolean {
  const input = Object(call.input) as Record<string, unknown>;
  if (call.tool !== "Edit" || typeof input.file_path !== "string") return false;
  const path = posix.resolve(ctx.cwd, input.file_path);
  const text = ctx.readFile(path);
  if (text === null) return false;
  const before = text.replace(/\r\n/g, "\n");
  const from = String(input.old_string ?? "").replace(/\r\n/g, "\n");
  const found = from ? before.split(from).length - 1 : 0;
  if (found === 0 || (found > 1 && input.replace_all !== true)) return false;
  const after = edited(call.tool, input, before);
  if (before === after) return false;
  if (codeLines(before) === codeLines(after)) return true;

  if (!ctx.tracked.has(posix.relative(ctx.cwd, path))) return false;
  const last = ctx.committed?.(path);
  if (last === null || last === undefined) return false;
  const disk = countLines(before);
  const next = countLines(after);
  const head = countLines(last.replace(/\r\n/g, "\n"));
  const added = [...next].some(([line, count]) => count > Math.max(disk.get(line) ?? 0, head.get(line) ?? 0));
  const removed = [...disk].filter(([line, count]) => count > (next.get(line) ?? 0)).map(([line]) => line);
  if (added || removed.length === 0 || removed.some((line) => head.has(line))) return false;
  // A removed line may hold several committed lines joined earlier: none of them may stay missing.
  // ponytail: text containment, a join that also rewrites the text gets through; parse the fields if that shows up.
  const bare = (line: string) => line.trim().replace(/[,;]+$/, "");
  const missing = [...head].filter(([line, count]) => count > (next.get(line) ?? 0)).map(([line]) => bare(line));
  if (removed.some((line) => missing.some((part) => part !== "" && line.includes(part)))) return false;
  // A removed line may be a committed line changed earlier: then each one has to give a committed line back.
  return lost(head, next) === 0 || lost(head, disk) - lost(head, next) === lost(disk, next);
}

/** The edit touches the public API: a file from `apiPaths` or a changed route. */
function touchesApi(tool: string, input: Record<string, unknown>, path: string, ctx: WatchContext): boolean {
  return isListed(posix.relative(ctx.cwd, path), ctx.rules.apiPaths)
    ? !changesOnlyImports(tool, input, path, ctx)
    : changesRoutes(tool, input, path, ctx);
}

/** An edit that would be `public_api` but for `harmlessEdit`. */
export function excusedEdit(call: Parameters<Classify>[0], ctx: ProjectContext): boolean {
  if (!harmlessEdit(call, ctx)) return false;
  const input = call.input as Record<string, unknown>;
  return touchesApi(call.tool, input, posix.resolve(ctx.cwd, input.file_path as string), ctx);
}

/** `Write`, `Edit`, `NotebookEdit`: category by path, routes and dependency changes. */
function classifyEdit(tool: string, input: Record<string, unknown>, ctx: WatchContext): Category | null {
  const target = tool === "NotebookEdit" ? input.notebook_path : input.file_path;
  if (typeof target !== "string") return null;
  const path = posix.resolve(ctx.cwd, target);
  const local = posix.relative(ctx.cwd, path);
  const place = placeCategory(local, ctx);
  return strictest([
    place === "public_api" ? null : place,
    /^(docker-compose|compose\.y.*ml$)/.test(posix.basename(path)) ? "service" : null,
    touchesApi(tool, input, path, ctx) && !harmlessEdit({ tool, input }, ctx) ? "public_api" : null,
    changesDependencies(tool, input, path, ctx) ? "dependency" : null,
  ]);
}

/** Paths named by a tool's input. File contents and search patterns are not paths. */
function toolPaths(tool: string, input: Record<string, unknown>, cwd: string): string[] {
  const paths = [input.file_path, input.notebook_path, input.path].filter((path) => typeof path === "string");
  if (tool === "Glob" && typeof input.pattern === "string") {
    const base = resolveTarget(cwd, typeof input.path === "string" ? input.path : ".");
    paths.push(resolveTarget(base, input.pattern));
  }
  return paths;
}

/** The tool only reads. `..` after a glob in a pattern collapses differently from how it is walked on disk. */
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
 * `irreversible` only because of reading protected paths: Claude gets a refusal without `held` (ADR-0032). Any
 * other reason or doubt: false.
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
