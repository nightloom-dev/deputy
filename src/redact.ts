// Вырезание секретов (SPEC §9): для импорта карточек и публичной страницы (SPEC §10).

const SECRET = '[секрет]';

// Начало ключа с коротким префиксом: не середина слова (`task-…`), но после `\n` из JSON — можно.
const START = String.raw`(?:(?<![A-Za-z0-9])|(?<=\\[nrt]))`;

// PEM; обрезанный блок без END вырезается до конца текста.
const PEM = /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g;

// JWT и JWE. Хвост с точками необязателен: совпадение съедает всё слово после первого `eyJ`, и следующие
// `eyJ` того же слова не перебираются заново (иначе квадратичное время). Без хвоста это не JWT.
const JWT = /eyJ[\w-]+(\.[\w-]+\.[\w-]*(?:\.[\w-]+){0,2})?/g;

const KEYS: RegExp[] = [
  /sk-ant-[\w-]{8,}/g, // Anthropic
  new RegExp(`${START}sk-(?:(?:proj|svcacct|admin)-[\\w-]{20,}|[A-Za-z0-9]{20,})`, 'g'), // OpenAI
  /gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}/g, // GitHub
  /(?:AKIA|ASIA)[A-Z0-9]{16}/g, // AWS
  // Пробелы ограничены: безграничный повтор на длинных пробелах даёт квадратичное время.
  /(?<=(?:aws_secret_access_key|secretAccessKey)(?:\\?["'])?\s{0,32}[=:]\s{0,32}(?:\\?["'])?)[A-Za-z0-9/+=]{30,}/gi,
  /xox[abeoprs]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}/g, // Slack
  /(?<=hooks\.slack\.com\/services\/)[\w/]+/g,
  new RegExp(`${START}(?:(?:sk|rk|pk)_(?:live|test)|whsec)_[A-Za-z0-9]{10,}`, 'g'), // Stripe
  new RegExp(`${START}(?:fm[12][a-z]?|fo1)_[\\w+/=-]{20,}`, 'g'), // Fly
];

// Имя, оканчивающееся на password или token, затем `=` или `:` (имя может быть в кавычках, как в JSON).
// Значение в кавычках — любое, с экранированными кавычками внутри; без кавычек — только после `=`.
// Части строками: ссылки на группы соседней части в литерале tsc считает ошибкой.
const TICK = '`';
const PAIR = new RegExp(
  [
    String.raw`((?:password|passwd|token)(?:\\?["'])?)([ \t]{0,32}(?:={1,3}|:)[ \t]{0,32})`,
    '(?:',
    String.raw`(["'${TICK}])(?!\3)((?:\\.|(?!\3)[^\\\n])*(?:\\(?=\3))?)(?=\3)`,
    '|',
    // `\"…\"` — строка внутри JSON: кавычка в самом значении там записана как `\\\"`.
    String.raw`(\\["'${TICK}])((?:(?:\\\\){2}|\\\\\5|\\\\[^\\\n]|(?!\5)\\[^\\\n]|[^\\\n])+)(?=\5)`,
    '|',
    String.raw`((?:(?!&[\w.-]+=)[^\s"'${TICK}\\])+)`,
    ')',
  ].join(''),
  'gi',
);

// Ссылка на переменную вместо значения. Без скобок — только ЗАГЛАВНЫЕ: `$ecret1` похож на пароль.
const QUOTED_REF = /^\$(?:[A-Z_][A-Z0-9_]*|env:\w+|\{[\w.]+\}|\{\{[ \w.]+\}\}|\([^)]*\))$/;

// Знаки после значения без кавычек (`token=abc;`). Циклом: `[;,.)}]+$` на длинном ряду знаков квадратичен.
function trimTail(bare: string): string {
  let end = bare.length;
  while (end > 0 && ';,.)}'.includes(bare[end - 1]!)) end--;
  return bare.slice(0, end);
}

// Явный код без кавычек. Всё неоднозначное вырезается: утечка хуже лишней замены.
const CODE = [
  /^\$(?:[A-Z_][A-Z0-9_]*|env:\w+)$/,
  /^\$\{\{?(?:[A-Za-z_][\w.]*)?$|^\$\(/,
  /^<[\p{L}_-]*>?$/u, // заполнитель `<ваш токен>`
  /^(?:await|new)$/,
  /^(?:process\.env|import\.meta\.env|os\.environ|req(?:uest)?\.(?:headers|body|query|params|cookies)|this|self)(?:\??\.[A-Za-z_]\w*|\[\w*\]?)*$/,
];
const CLOSED_CALL = /^[A-Za-z_]\w*(?:\??\.[A-Za-z_]\w*)*\(.*\)/;
const CALL_BEFORE_QUOTE = /^(?:\$\{)?[A-Za-z_][\w.?]*[([]$/; // `os.getenv("X")`, `${f("X")`
// Закрытые `${…}` с именем или вызовом и JSX `{a.b}`, `{f()}`. `{word}` и `${X:-abc}` — не код.
const NAME = String.raw`[A-Za-z_]\w*`;
const MEMBER = String.raw`\??\.${NAME}`;
const ARGS = String.raw`\([^\n{}]{0,200}\)`; // длина ограничена: иначе квадратичное время
const BRACED_CODE = new RegExp(
  String.raw`^(?:\$\{(?:${NAME}(?:${MEMBER})*(?:${ARGS})?|${NAME}:-)\}|\{${NAME}(?:(?:${MEMBER})+|(?:${MEMBER})*${ARGS})\})+`,
);
// С пробелами вокруг `=` это чаще строка кода, чем настройка: поле, элемент, начало вызова — тоже код.
const SPACED_CODE = /^[A-Za-z_]\w*(?:\??\.[A-Za-z_]|\(|\[)/;

function isCode(value: string, bare: string, spaced: boolean, next: string, rest: string): boolean {
  // После скобок в значении остаётся только пунктуация: `${PREFIX}hunter2` — не код.
  const braced = BRACED_CODE.exec(rest)?.[0];
  if (braced && /^(?:[;,.)}\]]|\/?>)*$/.test(bare.slice(braced.length))) return true;
  if (CODE.some((code) => code.test(value)) || CLOSED_CALL.test(bare)) return true;
  if (CALL_BEFORE_QUOTE.test(bare) && /["'`]/.test(next)) return true;
  return spaced && SPACED_CODE.test(value);
}

function redactPair(match: string, ...groups: (string | number | undefined)[]): string {
  const [name, sign, quote, quoted, escapedQuote, escaped, bare = ''] = groups as (string | undefined)[];
  const inQuotes = quoted ?? escaped;
  if (inQuotes !== undefined) {
    return QUOTED_REF.test(inQuotes) ? match : `${name}${sign}${quote ?? escapedQuote}${SECRET}`;
  }
  const [offset, text] = groups.slice(-2) as [number, string];
  const value = trimTail(bare);
  if (!/^[ \t]*=[ \t]*$/.test(sign!) || !value) return match;
  const end = offset + match.length;
  if (isCode(value, bare, sign !== '=', text.charAt(end), text.slice(end - bare.length))) return match;
  // `token = userToken` — присваивание переменной; `password = hunter2` — значение.
  if (sign !== '=' && /^[A-Za-z_]+$/.test(value)) return match;
  return `${name}${sign}${SECRET}${bare.slice(value.length)}`;
}

// `git@host` — адрес репозитория, `icon@2x.png` — имя файла.
const EMAIL = /(?<![\p{L}\d._%+-])(?!git@)[\p{L}\d._%+-]+@(?:[\p{L}\d-]+\.)+(?!(?:png|jpe?g|gif|svg|webp)\b)\p{L}{2,}/gu;

// Перед путём — не часть другого пути, но `\n` из JSON можно.
const HOME = /(?:(?<![\w.~-])|(?<=\\[nrt]))(?:\/(?:home|Users)\/|[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/))[^/\\\s"'`:;,()<>]+/g;

export function redact(text: string): string {
  const withoutBlocks = text.replace(PEM, SECRET).replace(JWT, (match, tail?: string) => (tail ? SECRET : match));
  const withoutKeys = KEYS.reduce((result, key) => result.replace(key, SECRET), withoutBlocks);
  return withoutKeys.replace(PAIR, redactPair).replace(EMAIL, '[почта]').replace(HOME, '~');
}
