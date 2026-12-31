// Redacting secrets (SPEC §9): for card import and the public page (SPEC §10).

const SECRET = '[secret]';

// Start of a key with a short prefix: not mid-word (`task-…`), but right after `\n` from JSON is fine.
const START = String.raw`(?:(?<![A-Za-z0-9])|(?<=\\[nrt]))`;

// PEM; a truncated block without END is redacted to the end of the text.
const PEM = /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g;

// JWT and JWE. The dotted tail is optional: the match eats the whole word after the first `eyJ`, and later
// `eyJ` of the same word are not retried (else quadratic time). Without a tail it is not a JWT.
const JWT = /eyJ[\w-]+(\.[\w-]+\.[\w-]*(?:\.[\w-]+){0,2})?/g;

const KEYS: RegExp[] = [
  /sk-ant-[\w-]{8,}/g, // Anthropic
  new RegExp(`${START}sk-(?:(?:proj|svcacct|admin)-[\\w-]{20,}|[A-Za-z0-9]{20,})`, 'g'), // OpenAI
  /gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}/g, // GitHub
  /(?:AKIA|ASIA)[A-Z0-9]{16}/g, // AWS
  // Spaces are bounded: an unbounded repeat on long spaces takes quadratic time.
  /(?<=(?:aws_secret_access_key|secretAccessKey)(?:\\?["'])?\s{0,32}[=:]\s{0,32}(?:\\?["'])?)[A-Za-z0-9/+=]{30,}/gi,
  /xox[abeoprs]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}/g, // Slack
  /(?<=hooks\.slack\.com\/services\/)[\w/]+/g,
  new RegExp(`${START}(?:(?:sk|rk|pk)_(?:live|test)|whsec)_[A-Za-z0-9]{10,}`, 'g'), // Stripe
  new RegExp(`${START}(?:fm[12][a-z]?|fo1)_[\\w+/=-]{20,}`, 'g'), // Fly
];

// A variable reference instead of a value. Without braces only UPPERCASE: `$ecret1` looks like a password.
// The length inside `$(…)` is bounded: else a run of `$(` without `)` takes quadratic time. Longer is a value.
const REF = String.raw`\$(?:[A-Z_][A-Z0-9_]*|env:\w+|\{[\w.]+\}|\{\{[ \w.]+\}\}|\([^)\n]{0,200}\))`;
const QUOTED_REF = new RegExp(`^${REF}$`);

// After an unclosed quote this is not a value: a tail of code or a phrase (`"token=" + x`, `password=` in text)
// or a reference. It is cut off in the pattern, not in the replacement: else the rest of the line with the next secret
// would stay unchecked.
const VALUE_AHEAD = String.raw`(?![ \t)\]},;+]|${REF}(?:[\r\n]|$))`;

// A name ending in password or token, then `=` or `:` (the name may be quoted, as in JSON).
// A quoted value is anything, with escaped quotes inside; an unquoted one only after `=`.
// Without a closing quote (truncated text) the value runs to the end of the line.
// Name case is matched by letter classes, without the `i` flag: case matters in a reference.
// The parts are strings: tsc reports references to groups of a neighbouring part in a literal as an error.
const TICK = '`';
const NAMES = ['password', 'passwd', 'token']
  .map((name) => name.replace(/./g, (letter) => `[${letter}${letter.toUpperCase()}]`))
  .join('|');
const NAME_PART = String.raw`(?:${NAMES})(?:\\{0,15}["'])?`;
const SIGN_PART = String.raw`[ \t]{0,32}(?:={1,3}|:)[ \t]{0,32}`;
// An unquoted value. A slash is part of it, but not `\n`, `\r`, `\t` and `\"` from JSON. After a slash the value ends
// before the next pair: `token=$(\password=abc` is code, and it must not swallow the second pair.
const BARE_CHAR = String.raw`(?!&[\w.-]+=)[^\s"'${TICK}\\]`;
const BARE_SLASH = String.raw`(?:(?:\\\\)+(?![nrt"'${TICK}\\])|\\(?![nrt\s"'${TICK}\\]))(?:(?!${NAME_PART}${SIGN_PART})${BARE_CHAR})*`;
// A quote after `=` closes a string opened by the same quote before the name (`"token="$TOKEN`, `"?token=".length`),
// and code or shell goes on after it. One of the two signs is not enough: `"token="hunter2` and
// `don't password='$abc` are values.
// A quote followed by `;` does not open a neighbouring string, it closes it: in `x="a";Password="$tr0ng` it is a value.
// The same before `,`, `&`, `|` if the line has an equal quote before it, opened after a separator, operator or space:
// `x="a",`, `x+"a",`. An escaped quote inside the neighbouring string does not end it: `x="a\"b",`. The length of the
// neighbouring string is unbounded: the lookbehind ends at the first equal unescaped quote, no quadratic time.
// But `", "&…` is the end of one string and the start of the next (`f("x ", "&token="$T)`, `f("a=", "&token="$T)`):
// the string `", "` before `&` is not code. So reads a space before the first quote or after the comma;
// the joined `x=","&password=` is a value.
// After `/`, `%`, `~`, `^`, `.`, `@` a quote just as often ends a string: `split("%","&…`, `"$URL/""&…`.
function openedBefore(quote: string): string {
  const content = String.raw`(?:\\${quote}|(?!${quote})[^\r\n])*`;
  const spacedBefore = String.raw`(?<=[ \t/%~^.@]${quote}[ \t]{0,32},[ \t]{0,32}${quote})`;
  const spacedAfter = String.raw`(?<=${quote}[ \t]{0,32},[ \t]{1,32}${quote})`;
  const emptyAfter = String.raw`(?<=[/%~^.@]${quote}${quote})`;
  const nextArgument = String.raw`(?=&)(?:${spacedBefore}|${spacedAfter}|${emptyAfter})`;
  const neighbor = String.raw`(?=[,&|])(?!${nextArgument})(?<=(?<![^=(\[{:,&|+\-*?!<>;/%~^.@ \t\r\n])${quote}${content}${quote})`;
  return String.raw`(?<=${quote}(?!;|${neighbor})[^\s"'${TICK}\\]{0,200}(?:${NAMES})${SIGN_PART}${quote})`;
}
function closesString(quote: string): string {
  const opened = openedBefore(quote);
  return String.raw`(?!${opened}(?:\$[\w{(]|\.[A-Za-z_]|[<>|&]))`;
}

// The same for a “closed” value: `"token="$TOKEN "https://x"`. Here the second quote does not close the value, it opens
// the next string: there is a space before it, and right after it no end and no separator
// (`"x",password="$ecret "}` is a value).
function runsIntoNextString(quote: string, char: string): string {
  const next = String.raw`\$[\w{(](?:(?!${char})[^\r\n])*(?<=[ \t])${quote}(?![\s,;)}\]]|$)`;
  return String.raw`(?!${openedBefore(quote)}${next})`;
}

const PAIR = new RegExp(
  [
    `(${NAME_PART})(${SIGN_PART})`,
    '(?:',
    // A slash before the last quote is part of the value only at the end of a line, for `'` before a space or sign.
    // Else it is an escaped quote of a truncated value `"abc1\"def2`, and the next branch takes it.
    String.raw`(["'${TICK}])(?!\3)${runsIntoNextString('\\3', '\\3')}((?:\\.|(?!\3)[^\\\n])*(?:\\(?=\3(?![^\r\n])|'(?![^\s,;)\]}"'${TICK}])))?)(?=\3)`,
    '|',
    // Unclosed quote. A branch after the closed one: else `'abc\'` would eat all to the end of the line.
    String.raw`(["'${TICK}])(?!\5)${VALUE_AHEAD}${closesString('\\5')}((?:\\.|[^\\\r\n])+\\?)(?=\r|\n|$)`,
    '|',
    // `\"…\"` is a string inside JSON, `\\\"…\\\"` under double escaping. With n slashes on the boundary quote
    // a slash in the value is written as 2n+2 slashes, a quote as 2n+1 slashes and a quote.
    // n+1 slashes and a quote is a wrong notation but not a boundary: else the rest of the value would leak.
    // The value is taken via lookahead and `\9`: no backtracking into it, else the time is exponential.
    // Before the value there may be two quotes or more (`\"\"x`, `\"\"\"x`): after two the branch below applies.
    String.raw`(\\{1,15})(["'${TICK}])${runsIntoNextString('\\7\\8', '\\8')}((?:\7\8(?:(?:\7\8)+(?!\7\8|["'${TICK}])|(?!\\*["'${TICK}]|\\+[nrt]|[\s)\]},;:+&>]|<\/|\/>|\.\w+\()))?)`,
    String.raw`(?=((?:\7\7\\\\|\7\7\\\8|\\\7\8|(?!\7\8)[^\n])+))(?:\10(?=\7\8)|${VALUE_AHEAD}${closesString('\\7\\8')}\10)`,
    '|',
    `((?:${BARE_CHAR})+(?:${BARE_SLASH})*|(?:${BARE_SLASH})+)`,
    '|',
    // Doubled, tripled and more: `""x`, `"""x"""`, `""""x""""`. A space, sign or call after two is empty.
    String.raw`((["'])\13(?:\13+(?!\13)|(?![\s"'${TICK})\]},;:+&>]|<\/|\/>|\.\w+\(|\\[nrt"'${TICK}])))((?:\\.|(?!\13)[^\\\r\n])+\\?)`,
    ')',
  ].join(''),
  'g',
);

// Signs after an unquoted value (`token=abc;`). A loop: `[;,.)}]+$` is quadratic on a long run of signs.
function trimTail(bare: string): string {
  let end = bare.length;
  while (end > 0 && ';,.)}'.includes(bare[end - 1]!)) end--;
  return bare.slice(0, end);
}

// Obvious unquoted code. Everything ambiguous is redacted: a leak is worse than an extra replacement.
const CODE = [
  /^\$(?:[A-Z_][A-Z0-9_]*|env:\w+)$/,
  /^\$\{\{?(?:[A-Za-z_][\w.]*)?$|^\$\(/,
  /^<[\p{L}_-]*>?$/u, // placeholder `<your token>`
  /^(?:await|new)$/,
  /^\\{1,2}[sSdDwW][*+?](?:\\{1,2}[sSdDwWb]|[*+?()[\]^|.])*(?:\/[a-z]*)?$/, // regex `\s*(\w+)`
  /^(?:process\.env|import\.meta\.env|os\.environ|req(?:uest)?\.(?:headers|body|query|params|cookies)|this|self)(?:\??\.[A-Za-z_]\w*|\[(?!secret\])\w*\]?)*$/, // `[secret]` marks a key, not an index
];
const CLOSED_CALL = /^[A-Za-z_]\w*(?:\??\.[A-Za-z_]\w*)*\([^\\]*\)/; // slash in parentheses: not a call: `abc1(\f(a)`
const CALL_BEFORE_QUOTE = /^(?:\$\{)?[A-Za-z_][\w.?]*[([]$/; // `os.getenv("X")`, `${f("X")`
// Closed `${…}` with a name or call and JSX `{a.b}`, `{f()}`. `{word}` and `${X:-abc}` are not code.
const NAME = String.raw`[A-Za-z_]\w*`;
const MEMBER = String.raw`\??\.${NAME}`;
const ARGS = String.raw`\([^\n{}]{0,200}\)`; // bounded length: else quadratic time
const BRACED_CODE = new RegExp(
  String.raw`^(?:\$\{(?:${NAME}(?:${MEMBER})*(?:${ARGS})?|${NAME}:-)\}|\{${NAME}(?:(?:${MEMBER})+|(?:${MEMBER})*${ARGS})\})+`,
);
// With spaces around `=` it is more often a line of code than a setting: a field, element, start of a call is code too.
const SPACED_CODE = /^[A-Za-z_]\w*(?:\??\.[A-Za-z_]|\(|\[)/;

function isCode(value: string, bare: string, spaced: boolean, next: string, rest: string): boolean {
  // Only punctuation may remain after braces in a value: `${PREFIX}hunter2` is not code.
  const braced = BRACED_CODE.exec(rest)?.[0];
  if (braced && /^(?:[;,.)}\]]|\/?>)*$/.test(bare.slice(braced.length))) return true;
  if (CODE.some((code) => code.test(value)) || CLOSED_CALL.test(bare)) return true;
  if (CALL_BEFORE_QUOTE.test(bare) && /["'`]/.test(next)) return true;
  return spaced && SPACED_CODE.test(value) && !value.includes(SECRET);
}

function redactPair(match: string, ...groups: (string | number | undefined)[]): string {
  const [name, sign, quote, quoted, openQuote, tail, slashes, escapedQuote, extraQuotes, escaped, bare = '', quotes, , inRun] =
    groups as (string | undefined)[];
  const inQuotes = quoted ?? tail ?? escaped ?? inRun;
  if (inQuotes !== undefined) {
    if (QUOTED_REF.test(inQuotes)) return match;
    return `${name}${sign}${quote ?? openQuote ?? quotes ?? `${slashes}${escapedQuote}${extraQuotes}`}${SECRET}`;
  }
  const [offset, text] = groups.slice(-2) as [number, string];
  const value = trimTail(bare);
  // A value of only `=` is the tail of `==` before an empty string: `password == ""`.
  if (!/^[ \t]*=[ \t]*$/.test(sign!) || !value || /^=+$/.test(value)) return match;
  const end = offset + match.length;
  if (isCode(value, bare, sign !== '=', text.charAt(end), text.slice(end - bare.length))) return match;
  // `token = userToken` assigns a variable; `password = hunter2` is a value.
  if (sign !== '=' && /^[A-Za-z_]+$/.test(value)) return match;
  return `${name}${sign}${SECRET}${bare.slice(value.length)}`;
}

// A truncated value that starts with what VALUE_AHEAD cuts off: `password="+abc1`. Only the quote itself tells it from
// the code `"token=" + x`: whether it opens or closes a string. The value is in a lookahead: a skipped match
// must not hide the next pair on the same line.
const CUT_VALUE = new RegExp(
  // Escaped quote and slash as in PAIR. The value is taken via lookahead and `\3`: no backtracking into it.
  String.raw`${NAME_PART}${SIGN_PART}(\\{0,15})(["'${TICK}])(?=([ \t)\]},;+](?:\1\1\\\\|\1\1\\\2|(?!\1\2)[^\r\n])*))(?=\3(?![^\r\n]))`,
  'g',
);
// A quote with the slashes before it (lookbehind, so a long run of slashes is not quadratic) or the end of the line.
const QUOTE_OR_EOL = /(?<!\\)\\*["'`]|[\r\n]/g;

// A quote opens a string if the line has an even number of equal ones (same slash count) before it.
function redactCutValues(text: string): string {
  const marks = text.matchAll(QUOTE_OR_EOL);
  let mark = marks.next().value;
  const odd = new Set<string>();
  let result = '';
  let done = 0;
  for (const match of text.matchAll(CUT_VALUE)) {
    const [prefix, slashes, quote, value] = match as unknown as [string, string, string, string];
    const start = match.index + prefix.length;
    const own = slashes + quote;
    for (; mark && mark.index < start - own.length; mark = marks.next().value) {
      if (mark[0] === '\n' || mark[0] === '\r') odd.clear();
      else if (!odd.delete(mark[0])) odd.add(mark[0]);
    }
    // Without letters and digits it is not a value but a tail of code: `token=`);` at the end of a multiline template.
    // An escaped quote in the rest of the line signals a value, not code: then we do not trust the quote count.
    const escaped = value.includes(`${slashes}${slashes}\\${quote}`);
    if (start < done || (odd.has(own) && !escaped) || !/[\p{L}\d]/u.test(value)) continue;
    result += text.slice(done, start) + SECRET;
    done = start + value.length;
  }
  return result + text.slice(done);
}

// `Authorization: Bearer x`, also in JSON, `headers.set("Authorization", "Bearer x")` and as a pair
// `{"name":"Authorization","value":"Bearer x"}`. Spaces and slashes are bounded: else quadratic time.
const QUOTE = String.raw`\\{0,15}["'${TICK}]`;
const GAP = String.raw`(?:\s|\\{1,15}[nrt]){0,64}`;
const PAIR_VALUE = `${QUOTE}${GAP},${GAP}(?:${QUOTE})?value(?:${QUOTE})?${GAP}:${GAP}`;
const HEADER_SIGN = String.raw`(?:\\?["'${TICK}])?\]?[ \t]{0,32}[:=,][ \t]{0,32}`;
const BEARER = new RegExp(
  String.raw`(authorization(?:${PAIR_VALUE}|${HEADER_SIGN})(?:${QUOTE})?bearer[ \t]{1,32})([^\s"'${TICK}\\,;]+)`,
  'gi',
);

// Password in `scheme://user:password@host`, slashes may be escaped as in JSON: `https:\/\/`. The name is bounded,
// `/?#` end the host address: else `host:80/a@b` is a password. `'` is a valid password sign (RFC 3986), but in an
// address opened with the same quote `'` closes the string if signs and a quote follow (`','a@b.io'`) or a port
// (or nothing) precedes it and a code or markup sign follows: `'http://h:80'>a@b.io`, `'http://h:'+port`.
// `@` in the name is invalid under RFC 3986 but occurs: `user@server:password@host`, an email instead of a name.
const URL_USER = String.raw`:(?:\\{0,15}\/){2}[^\s/?#:"'${TICK}\\]{0,256}:`;
const URL_CHAR = String.raw`[^\s/?#"'${TICK}]`;
const OPENED = String.raw`(?<='[A-Za-z][\w+.-]{0,31})`;
// A variable port (`:${PORT}'`) is a port too. Digits or a variable, `'` and `<>&|.:=%` (after a variable also
// `,;+)]}`) start a password if the same string closes further on, after `@host`: `'u:2024'.x@db'`, `'u:$abc'+x@db'`.
const VAR_PORT = String.raw`\$(?:[A-Za-z_]\w{0,64}|\{[\w.]{1,64}\})`;
const CLOSED_AFTER_HOST = String.raw`[^\s"'${TICK}]*@[^\s"'${TICK}@]*'(?![A-Za-z0-9])`;
const AFTER_PORT = String.raw`(?!\d{1,5}'[,;+)\]}]|${VAR_PORT}'[,;+)\]}](?!${CLOSED_AFTER_HOST})|(?:\d{1,5}|${VAR_PORT})'[<>&|.:=%](?!${CLOSED_AFTER_HOST})|'[,;+)\]}])`;
const NEXT_STRING = String.raw`[,;+)\]}]{1,8}["'${TICK}]`;
const URL_PASSWORDS = [
  `(${OPENED}${URL_USER})${AFTER_PORT}((?:${URL_CHAR}|'(?!${NEXT_STRING}))+)(?=@)`,
  `((?!${OPENED})${URL_USER})((?:${URL_CHAR}|')+)(?=@)`,
].map((source) => new RegExp(source, 'g'));

// A variable reference, placeholder or call in place of a header or URL secret.
function isRef(value: string, next: string): boolean {
  if (CALL_BEFORE_QUOTE.test(value) && /["'`]/.test(next)) return true;
  return [value, trimTail(value)].some(
    (v) => QUOTED_REF.test(v) || CODE.some((code) => code.test(v)) || BRACED_CODE.exec(v)?.[0] === v,
  );
}

function redactValue(match: string, before: string, value: string, offset: number, text: string): string {
  if (isRef(value, text.charAt(offset + match.length))) return match;
  return `${before}${SECRET}${value.slice(trimTail(value).length)}`;
}

// `git@host` is a repository address, `icon@2x.png` is a file name.
const EMAIL = /(?<![\p{L}\d._%+-])(?!git@)[\p{L}\d._%+-]+@(?:[\p{L}\d-]+\.)+(?!(?:png|jpe?g|gif|svg|webp)\b)\p{L}{2,}/gu;

// Before the path: not part of another path, but `\n` from JSON is fine.
const HOME = /(?:(?<![\w.~-])|(?<=\\[nrt]))(?:\/(?:home|Users)\/|[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/))[^/\\\s"'`:;,()<>]+/g;

export function redact(text: string): string {
  const withoutBlocks = text.replace(PEM, SECRET).replace(JWT, (match, tail?: string) => (tail ? SECRET : match));
  const withoutKeys = KEYS.reduce((result, key) => result.replace(key, SECRET), withoutBlocks);
  // The URL password goes before email: else `password@host.com` becomes an “email”.
  const withoutAuth = URL_PASSWORDS.reduce(
    (result, url) => result.replace(url, redactValue),
    withoutKeys.replace(BEARER, redactValue),
  );
  const withoutPairs = redactCutValues(withoutAuth.replace(PAIR, redactPair));
  return withoutPairs.replace(EMAIL, '[email]').replace(HOME, '~');
}
