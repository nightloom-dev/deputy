// Вырезание секретов (SPEC §9): для импорта карточек и публичной страницы (SPEC §10).

const SECRET = '[secret]';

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

// Ссылка на переменную вместо значения. Без скобок — только ЗАГЛАВНЫЕ: `$ecret1` похож на пароль.
// Длина внутри `$(…)` ограничена: иначе ряд `$(` без `)` даёт квадратичное время. Длиннее — вырезается как значение.
const REF = String.raw`\$(?:[A-Z_][A-Z0-9_]*|env:\w+|\{[\w.]+\}|\{\{[ \w.]+\}\}|\([^)\n]{0,200}\))`;
const QUOTED_REF = new RegExp(`^${REF}$`);

// После незакрытой кавычки это не значение: хвост кода или фразы (`"token=" + x`, `password=` в тексте) или ссылка.
// Отсекается в самом шаблоне, а не в замене: иначе остаток строки со следующим секретом остался бы непроверенным.
const VALUE_AHEAD = String.raw`(?![ \t)\]},;+]|${REF}(?:[\r\n]|$))`;

// Имя, оканчивающееся на password или token, затем `=` или `:` (имя может быть в кавычках, как в JSON).
// Значение в кавычках — любое, с экранированными кавычками внутри; без кавычек — только после `=`.
// Без закрывающей кавычки (обрезанный текст) значение идёт до конца строки.
// Регистр имени — классами букв, без флага `i`: в ссылке регистр важен.
// Части строками: ссылки на группы соседней части в литерале tsc считает ошибкой.
const TICK = '`';
const NAMES = ['password', 'passwd', 'token']
  .map((name) => name.replace(/./g, (letter) => `[${letter}${letter.toUpperCase()}]`))
  .join('|');
const NAME_PART = String.raw`(?:${NAMES})(?:\\{0,15}["'])?`;
const SIGN_PART = String.raw`[ \t]{0,32}(?:={1,3}|:)[ \t]{0,32}`;
// Значение без кавычек. Слэш — его часть, но не `\n`, `\r`, `\t` и `\"` из JSON. После слэша значение кончается перед
// следующей парой: `token=$(\password=abc` — код, и вторую пару он поглотить не должен.
const BARE_CHAR = String.raw`(?!&[\w.-]+=)[^\s"'${TICK}\\]`;
const BARE_SLASH = String.raw`(?:(?:\\\\)+(?![nrt"'${TICK}\\])|\\(?![nrt\s"'${TICK}\\]))(?:(?!${NAME_PART}${SIGN_PART})${BARE_CHAR})*`;
// Кавычка после `=` закрывает строку, открытую такой же перед именем (`"token="$TOKEN`, `"?token=".length`), а дальше
// продолжение кода или шелла. Одного из двух признаков мало: `"token="hunter2` и `don't password='$abc` — значения.
// Кавычка, за которой `;`, не открывает, а закрывает соседнюю: `x="a";Password="$tr0ng` — значение.
// Перед `,`, `&`, `|` то же — если до неё в строке есть такая же, открытая после разделителя, оператора или пробела:
// `x="a",`, `x+"a",`. Экранированная кавычка внутри соседней строки её не кончает: `x="a\"b",`. Длину соседней строки
// не ограничиваем: просмотр назад кончается на первой неэкранированной такой же кавычке, квадратичного времени нет.
// Но `", "&…` — это конец строки и начало следующей (`f("x ", "&token="$T)`, `f("a=", "&token="$T)`): строка `", "`
// перед `&` — не код. Так читается пробел перед первой кавычкой или после запятой; слитное `x=","&password=` — значение.
// После `/`, `%`, `~`, `^`, `.`, `@` кавычка так же часто кончает строку: `split("%","&…`, `"$URL/""&…`.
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

// То же для «закрытого» значения: `"token="$TOKEN "https://x"`. Вторая кавычка здесь не закрывает значение, а открывает
// следующую строку: перед ней пробел, сразу за ней — не конец и не разделитель (`"x",password="$ecret "}` — значение).
function runsIntoNextString(quote: string, char: string): string {
  const next = String.raw`\$[\w{(](?:(?!${char})[^\r\n])*(?<=[ \t])${quote}(?![\s,;)}\]]|$)`;
  return String.raw`(?!${openedBefore(quote)}${next})`;
}

const PAIR = new RegExp(
  [
    `(${NAME_PART})(${SIGN_PART})`,
    '(?:',
    // Слэш перед последней кавычкой — часть значения только в конце строки, а у `'` ещё и перед пробелом или знаком.
    // Иначе это экранированная кавычка обрезанного значения `"abc1\"def2`, и его берёт следующая ветка.
    String.raw`(["'${TICK}])(?!\3)${runsIntoNextString('\\3', '\\3')}((?:\\.|(?!\3)[^\\\n])*(?:\\(?=\3(?![^\r\n])|'(?![^\s,;)\]}"'${TICK}])))?)(?=\3)`,
    '|',
    // Незакрытая кавычка. Отдельной веткой после закрытой: иначе `'abc\'` съел бы всё до конца строки.
    String.raw`(["'${TICK}])(?!\5)${VALUE_AHEAD}${closesString('\\5')}((?:\\.|[^\\\r\n])+\\?)(?=\r|\n|$)`,
    '|',
    // `\"…\"` — строка внутри JSON, при двойном экранировании `\\\"…\\\"`. При n слэшах у кавычки-границы
    // слэш в значении записан как 2n+2 слэша, кавычка — как 2n+1 слэш и кавычка.
    // n+1 слэш и кавычка — неверная запись, но не граница: иначе остаток значения утёк бы.
    // Значение берётся через lookahead и `\9`: без возвратов внутрь, иначе время экспоненциальное.
    // Перед значением кавычек может быть две и больше (`\"\"x`, `\"\"\"x`): после двух действует то же, что в ветке ниже.
    String.raw`(\\{1,15})(["'${TICK}])${runsIntoNextString('\\7\\8', '\\8')}((?:\7\8(?:(?:\7\8)+(?!\7\8|["'${TICK}])|(?!\\*["'${TICK}]|\\+[nrt]|[\s)\]},;:+&>]|<\/|\/>|\.\w+\()))?)`,
    String.raw`(?=((?:\7\7\\\\|\7\7\\\8|\\\7\8|(?!\7\8)[^\n])+))(?:\10(?=\7\8)|${VALUE_AHEAD}${closesString('\\7\\8')}\10)`,
    '|',
    `((?:${BARE_CHAR})+(?:${BARE_SLASH})*|(?:${BARE_SLASH})+)`,
    '|',
    // Удвоенные, утроенные и больше: `""x`, `"""x"""`, `""""x""""`. После двух пробел, знак или вызов метода — это пустая строка в коде.
    String.raw`((["'])\13(?:\13+(?!\13)|(?![\s"'${TICK})\]},;:+&>]|<\/|\/>|\.\w+\(|\\[nrt"'${TICK}])))((?:\\.|(?!\13)[^\\\r\n])+\\?)`,
    ')',
  ].join(''),
  'g',
);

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
  /^\\{1,2}[sSdDwW][*+?](?:\\{1,2}[sSdDwWb]|[*+?()[\]^|.])*(?:\/[a-z]*)?$/, // регулярка `\s*(\w+)`
  /^(?:process\.env|import\.meta\.env|os\.environ|req(?:uest)?\.(?:headers|body|query|params|cookies)|this|self)(?:\??\.[A-Za-z_]\w*|\[(?!secret\])\w*\]?)*$/, // `[secret]` — метка на месте ключа, не индекс
];
const CLOSED_CALL = /^[A-Za-z_]\w*(?:\??\.[A-Za-z_]\w*)*\([^\\]*\)/; // слэш в скобках — уже не вызов: `abc1(\f(a)`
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
  // Значение из одних `=` — хвост `==` перед пустой строкой: `password == ""`.
  if (!/^[ \t]*=[ \t]*$/.test(sign!) || !value || /^=+$/.test(value)) return match;
  const end = offset + match.length;
  if (isCode(value, bare, sign !== '=', text.charAt(end), text.slice(end - bare.length))) return match;
  // `token = userToken` — присваивание переменной; `password = hunter2` — значение.
  if (sign !== '=' && /^[A-Za-z_]+$/.test(value)) return match;
  return `${name}${sign}${SECRET}${bare.slice(value.length)}`;
}

// Обрезанное значение, начинающееся с того, что отсекает VALUE_AHEAD: `password="+abc1`. От кода `"token=" + x` его
// отличает только сама кавычка: открывает она строку или закрывает. Значение — в lookahead: пропущенное совпадение
// не должно прятать следующую пару в той же строке.
const CUT_VALUE = new RegExp(
  // Экранированные кавычка и слэш — как в PAIR. Значение берётся через lookahead и `\3`: без возвратов внутрь.
  String.raw`${NAME_PART}${SIGN_PART}(\\{0,15})(["'${TICK}])(?=([ \t)\]},;+](?:\1\1\\\\|\1\1\\\2|(?!\1\2)[^\r\n])*))(?=\3(?![^\r\n]))`,
  'g',
);
// Кавычка вместе со слэшами перед ней (lookbehind — чтобы длинный ряд слэшей не стал квадратичным) или конец строки.
const QUOTE_OR_EOL = /(?<!\\)\\*["'`]|[\r\n]/g;

// Кавычка открывает строку, если таких же (с тем же числом слэшей) до неё в строке чётное число.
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
    // Без букв и цифр это не значение, а хвост кода: `token=`);` в конце многострочного шаблона.
    // Экранированная кавычка в остатке строки — признак значения, а не кода: тогда счёту кавычек не верим.
    const escaped = value.includes(`${slashes}${slashes}\\${quote}`);
    if (start < done || (odd.has(own) && !escaped) || !/[\p{L}\d]/u.test(value)) continue;
    result += text.slice(done, start) + SECRET;
    done = start + value.length;
  }
  return result + text.slice(done);
}

// `Authorization: Bearer x`, в том числе в JSON, `headers.set("Authorization", "Bearer x")` и парой
// `{"name":"Authorization","value":"Bearer x"}`. Пробелы и слэши ограничены: иначе квадратичное время.
const QUOTE = String.raw`\\{0,15}["'${TICK}]`;
const GAP = String.raw`(?:\s|\\{1,15}[nrt]){0,64}`;
const PAIR_VALUE = `${QUOTE}${GAP},${GAP}(?:${QUOTE})?value(?:${QUOTE})?${GAP}:${GAP}`;
const HEADER_SIGN = String.raw`(?:\\?["'${TICK}])?\]?[ \t]{0,32}[:=,][ \t]{0,32}`;
const BEARER = new RegExp(
  String.raw`(authorization(?:${PAIR_VALUE}|${HEADER_SIGN})(?:${QUOTE})?bearer[ \t]{1,32})([^\s"'${TICK}\\,;]+)`,
  'gi',
);

// Пароль в `схема://user:пароль@host`, слэши бывают экранированы, как в JSON: `https:\/\/`. Имя ограничено,
// `/?#` кончают адрес хоста: иначе `host:80/a@b` — пароль. `'` — допустимый знак пароля (RFC 3986), но в адресе,
// открытом такой же кавычкой, `'` закрывает строку, если за ним знаки и снова кавычка (`','a@b.io'`) или перед
// ним порт (или пусто) и дальше знак кода или разметки: `'http://h:80'>a@b.io`, `'http://h:'+port`.
// `@` в имени неверен по RFC 3986, но встречается: `user@server:пароль@host`, почта вместо имени.
const URL_USER = String.raw`:(?:\\{0,15}\/){2}[^\s/?#:"'${TICK}\\]{0,256}:`;
const URL_CHAR = String.raw`[^\s/?#"'${TICK}]`;
const OPENED = String.raw`(?<='[A-Za-z][\w+.-]{0,31})`;
// Порт переменной (`:${PORT}'`) — тоже порт. Цифры или переменная, `'` и `<>&|.:=%` (после переменной — и `,;+)]}`)
// — начало пароля, если та же строка закрывается дальше, после `@host`: `'u:2024'.x@db'`, `'u:$abc'+x@db'`.
const VAR_PORT = String.raw`\$(?:[A-Za-z_]\w{0,64}|\{[\w.]{1,64}\})`;
const CLOSED_AFTER_HOST = String.raw`[^\s"'${TICK}]*@[^\s"'${TICK}@]*'(?![A-Za-z0-9])`;
const AFTER_PORT = String.raw`(?!\d{1,5}'[,;+)\]}]|${VAR_PORT}'[,;+)\]}](?!${CLOSED_AFTER_HOST})|(?:\d{1,5}|${VAR_PORT})'[<>&|.:=%](?!${CLOSED_AFTER_HOST})|'[,;+)\]}])`;
const NEXT_STRING = String.raw`[,;+)\]}]{1,8}["'${TICK}]`;
const URL_PASSWORDS = [
  `(${OPENED}${URL_USER})${AFTER_PORT}((?:${URL_CHAR}|'(?!${NEXT_STRING}))+)(?=@)`,
  `((?!${OPENED})${URL_USER})((?:${URL_CHAR}|')+)(?=@)`,
].map((source) => new RegExp(source, 'g'));

// Ссылка на переменную, заполнитель или вызов на месте секрета заголовка и URL.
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

// `git@host` — адрес репозитория, `icon@2x.png` — имя файла.
const EMAIL = /(?<![\p{L}\d._%+-])(?!git@)[\p{L}\d._%+-]+@(?:[\p{L}\d-]+\.)+(?!(?:png|jpe?g|gif|svg|webp)\b)\p{L}{2,}/gu;

// Перед путём — не часть другого пути, но `\n` из JSON можно.
const HOME = /(?:(?<![\w.~-])|(?<=\\[nrt]))(?:\/(?:home|Users)\/|[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/))[^/\\\s"'`:;,()<>]+/g;

export function redact(text: string): string {
  const withoutBlocks = text.replace(PEM, SECRET).replace(JWT, (match, tail?: string) => (tail ? SECRET : match));
  const withoutKeys = KEYS.reduce((result, key) => result.replace(key, SECRET), withoutBlocks);
  // Пароль в URL — до почты: `пароль@host.com` иначе станет «почтой».
  const withoutAuth = URL_PASSWORDS.reduce(
    (result, url) => result.replace(url, redactValue),
    withoutKeys.replace(BEARER, redactValue),
  );
  const withoutPairs = redactCutValues(withoutAuth.replace(PAIR, redactPair));
  return withoutPairs.replace(EMAIL, '[email]').replace(HOME, '~');
}
