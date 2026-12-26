// Вырезание секретов (SPEC §9): для импорта карточек и публичной страницы (SPEC §10).

const SECRET = '[секрет]';

// Начало ключа с коротким префиксом: не середина слова (`task-…`), но после `\n` из JSON — можно.
const START = String.raw`(?:(?<![A-Za-z0-9])|(?<=\\[nrt]))`;

const KEYS: RegExp[] = [
  // PEM; обрезанный блок без END вырезается до конца текста
  /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g,
  /eyJ[\w-]+\.[\w-]+\.[\w-]*(?:\.[\w-]+){0,2}/g, // JWT и JWE
  /sk-ant-[\w-]{8,}/g, // Anthropic
  new RegExp(`${START}sk-(?:(?:proj|svcacct|admin)-[\\w-]{20,}|[A-Za-z0-9]{20,})`, 'g'), // OpenAI
  /gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}/g, // GitHub
  /(?:AKIA|ASIA)[A-Z0-9]{16}/g, // AWS
  /(?<=aws_secret_access_key["']?\s*[=:]\s*["']?)[A-Za-z0-9/+=]{30,}/gi,
  /xox[abeoprs]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}/g, // Slack
  /(?<=hooks\.slack\.com\/services\/)[\w/]+/g,
  new RegExp(`${START}(?:(?:sk|rk|pk)_(?:live|test)|whsec)_[A-Za-z0-9]{10,}`, 'g'), // Stripe
  new RegExp(`${START}(?:fm[12][a-z]?|fo1)_[\\w+/=-]{20,}`, 'g'), // Fly
];

// Имя, оканчивающееся на password или token, затем `=` или `:` (имя может быть в кавычках, как в JSON).
// Значение в кавычках — любое; без кавычек — только после `=`.
const PAIR =
  /((?:password|passwd|token)(?:\\?["'])?)([ \t]*(?:={1,3}|:)[ \t]*)(?:(\\?["'`])((?:(?!\3)[^\\\n]|\\(?!["'`]).)+)(?=\3)|((?:(?!&[\w.-]+=)[^\s"'`\\])+))/gi;

// Выражение кода, а не значение: вызов, поле объекта, элемент, ссылка на переменную окружения.
const CODE = /^(?:\$|<|(?:await|new)$|[A-Za-z_]\w*(?:\??\.[A-Za-z_]|\(|\[))/;

function redactPair(match: string, name: string, sign: string, quote?: string, quoted?: string, bare?: string): string {
  if (quoted !== undefined) return quoted.startsWith('$') ? match : `${name}${sign}${quote}${SECRET}`;
  const value = (bare ?? '').replace(/[;,.)}]+$/, '');
  if (!/^[ \t]*=[ \t]*$/.test(sign) || !value || CODE.test(value)) return match;
  // `token = userToken` — присваивание переменной; `password = hunter2` — значение.
  if (sign !== '=' && /^[A-Za-z_]+$/.test(value)) return match;
  return `${name}${sign}${SECRET}${(bare ?? '').slice(value.length)}`;
}

// `git@host` — адрес репозитория, `icon@2x.png` — имя файла.
const EMAIL = /(?<![\p{L}\d._%+-])(?!git@)[\p{L}\d._%+-]+@(?:[\p{L}\d-]+\.)+(?!(?:png|jpe?g|gif|svg|webp)\b)\p{L}{2,}/gu;

const HOME = /(?<![\w.~-])(?:\/(?:home|Users)\/|[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/))[^/\\\s"'`:;,()<>]+/g;

export function redact(text: string): string {
  const withoutKeys = KEYS.reduce((result, key) => result.replace(key, SECRET), text);
  return withoutKeys.replace(PAIR, redactPair).replace(EMAIL, '[почта]').replace(HOME, '~');
}
