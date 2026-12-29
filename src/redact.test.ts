import assert from 'node:assert/strict';
import { test } from 'node:test';
import { redact } from './redact.ts';

// Поддельные значения собираются из частей: цельную строку нашёл бы gitleaks.
const fake = (...parts: string[]) => parts.join('');
const body = fake('Ab3dEf6hIj', '9kLm2nOp5q', 'Rs8tUv1wXy', '4zAb7cDe0f');

const keys: Record<string, string> = {
  anthropic: fake('sk-', 'ant-api03-', body, '-_AA'),
  openai: fake('sk-', body),
  openaiProject: fake('sk-', 'proj-', body, '_x-', body),
  githubClassic: fake('gh', 'p_', body),
  githubServer: fake('gh', 's_', body),
  githubFine: fake('github_', 'pat_', body, '_', body),
  awsId: fake('AK', 'IA', 'ABCDEFGHIJ234567'),
  awsSession: fake('AS', 'IA', 'ABCDEFGHIJ234567'),
  slackBot: fake('xo', 'xb-', '1234567890-', body),
  slackApp: fake('xa', 'pp-1-', body),
  stripeSecret: fake('sk_', 'live_', body),
  stripeRestricted: fake('rk_', 'test_', body),
  stripeWebhook: fake('wh', 'sec_', body),
  flyMacaroon: fake('fm', '2_', body, '+/', body, '='),
  flyOld: fake('fo', '1_', body),
  jwt: fake('ey', 'JhbGciOiJIUzI1NiJ9', '.', 'eyJzdWIiOiIxIn0', '.', body),
};

test('ключи известных форматов и JWT вырезаются из текста, JSON и после \\n', () => {
  for (const [name, key] of Object.entries(keys)) {
    for (const text of [key, `ключ ${key}, дальше`, `{"v":"${key}"}`, `a\\n${key}`, `KEY=${key}`]) {
      const clean = redact(text);
      assert.ok(!clean.includes(key) && !clean.includes(body) && clean.includes('[secret]'), `${name}: ${clean}`);
    }
  }
});

test('несколько токенов Fly в одном заголовке', () => {
  const header = `FlyV1 ${keys.flyMacaroon},${keys.flyOld}`;
  assert.equal(redact(header), 'FlyV1 [secret],[secret]');
});

test('секрет AWS и вебхук Slack', () => {
  assert.equal(redact(fake('aws_secret_access_key = ', body)), 'aws_secret_access_key = [secret]');
  const hook = redact(fake('https://hooks.slack.com/', 'services/T000/B000/', body));
  assert.equal(hook, 'https://hooks.slack.com/services/[secret]');
});

test('PEM вырезается целиком, и обрезанный тоже', () => {
  const begin = fake('-----BEGIN RSA ', 'PRIVATE KEY-----');
  const end = fake('-----END RSA ', 'PRIVATE KEY-----');
  assert.equal(redact(`до\n${begin}\n${body}\n${end}\nпосле`), 'до\n[secret]\nпосле');
  assert.equal(redact(`${begin}\\n${body}\\n${end}`), '[secret]');
  assert.equal(redact(`до\n${begin}\n${body}`), 'до\n[secret]');
});

test('пары password= и token=', () => {
  const p = fake('hun', 'ter2!x;y&z');
  const cases: [string, string][] = [
    [`password=${p}`, 'password=[secret]'],
    [`DB_PASSWORD="${p} с пробелом"`, 'DB_PASSWORD="[secret]"'],
    [`PASSWD='${p}'`, "PASSWD='[secret]'"],
    [`export GITHUB_TOKEN=abcdef;`, 'export GITHUB_TOKEN=[secret];'],
    [`/a?token=abc123&page=2`, '/a?token=[secret]&page=2'],
    [`password = hunter2`, 'password = [secret]'],
    [`{"password": "${p}"}`, '{"password": "[secret]"}'],
    [`{\\"token\\":\\"${p}\\"}`, '{\\"token\\":\\"[secret]\\"}'],
    [`curl --token=abc123 url`, 'curl --token=[secret] url'],
  ];
  for (const [text, expected] of cases) assert.equal(redact(text), expected);
});

test('почта', () => {
  assert.equal(redact('пиши на ivan.petrov+bd@mail.example.co.uk.'), 'пиши на [email].');
  assert.equal(redact('<иван@почта.рф>'), '<[email]>');
});

test('домашний путь заменяется на ~', () => {
  assert.equal(redact('cat /home/ivan/app/a.ts'), 'cat ~/app/a.ts');
  assert.equal(redact('"/Users/ivan.p/.ssh" и /home/ivan'), '"~/.ssh" и ~');
  assert.equal(redact('C:\\Users\\ivan\\app'), '~\\app');
  assert.equal(redact('file:///home/ivan/x'), 'file://~/x');
});

test('обычный текст и код не меняются', () => {
  const samples = [
    'Не надо, лишнее: перепиши без новой зависимости.',
    'const token = getToken();',
    'const token = req.headers.authorization;',
    'token = userToken',
    'token=await refresh()',
    'password=$DB_PASSWORD token="${TOKEN}" token=<ваш токен>',
    'function f(password: string, token?: Token) {}',
    'if (password === undefined) return;',
    'max_tokens=1000, maxTokens: 4096, tokenCount = 5',
    '<input type="password" name="pwd">',
    'npm i @types/node@26.6.12 && git clone git@github.com:org/repo.git',
    'src="icon@2x.png"',
    'https://example.com/home/settings и ./home/x',
    'task-abcdefghijklmnopqrstuvwxyz0123, risk-assessment, git log sk-1',
    'commit bc21837f9a1c4e5d6b7a8c9d0e1f2a3b4c5d6e7f',
  ];
  for (const text of samples) assert.equal(redact(text), text);
});

test('домашний путь после \\n, \\r, \\t из JSON', () => {
  for (const esc of ['\\n', '\\r', '\\t']) {
    assert.equal(redact(`a${esc}/home/ivan/x`), `a${esc}~/x`);
    assert.equal(redact(`a${esc}C:\\Users\\ivan\\x`), `a${esc}~\\x`);
  }
});

test('значение в кавычках с экранированной кавычкой и обратным слэшем', () => {
  const cases: [string, string][] = [
    ['password="ab\\"cd"', 'password="[secret]"'],
    ["token='ab\\'cd' x", "token='[secret]' x"],
    ["password='abc\\' x", "password='[secret]' x"],
    ['{"password":"ab\\"cd","a":1}', '{"password":"[secret]","a":1}'],
    ['{\\"password\\":\\"ab\\\\\\"cd\\",\\"a\\":1}', '{\\"password\\":\\"[secret]\\",\\"a\\":1}'],
    ['{\\"token\\":\\"ab\\\\\\\\\\"}', '{\\"token\\":\\"[secret]\\"}'],
  ];
  for (const [text, expected] of cases) assert.equal(redact(text), expected, text);
});

test('значения, похожие на код, вырезаются', () => {
  for (const value of ['abc.def123', 'hunter.two', 'foo(bar', 'foo[1', '$ecret1', '<a1!', '${X:-abc123}']) {
    for (const text of [`password=${value}`, `password="${value}"`]) {
      assert.ok(!redact(text).includes(value), `${text}: ${redact(text)}`);
    }
  }
  assert.equal(redact('password = $ecret1'), 'password = [secret]');
});

test('явный код не меняется', () => {
  const samples = [
    'token=process.env.API_TOKEN;',
    'token=req.headers.authorization',
    'token=getToken();',
    'token=auth.issue(user).value',
    'token=os.getenv("TOKEN")',
    "token=process.env['TOKEN']",
    'password=$(cat /run/pw) token="${{ secrets.TOKEN }}"',
    'token=${{ secrets.TOKEN }}',
    'password="$DB_PASSWORD" token=${TOKEN}',
  ];
  for (const text of samples) assert.equal(redact(text), text);
});

test('закрытое ${…} и JSX с именем или вызовом не портятся', () => {
  const samples = [
    '`token=${encodeURIComponent(t)}&a=1`',
    '`token=${encodeURIComponent(user.token)}`;',
    '`token=${sign(a, b)}&a=1`',
    '`token=${f("x")}`',
    '`token=${a}${b.c}`',
    'token=${TOKEN:-}',
    '<A token={user.token} />',
    '<A token={getToken()}/>',
  ];
  for (const text of samples) assert.equal(redact(text), text);
});

test('литерал в скобках и рядом с ними вырезается', () => {
  for (const value of ['${X:-abc123}', '${PREFIX}hunter2', '{user.token}hunter2', '{hunter2}']) {
    const clean = redact(`password=${value}`);
    assert.ok(clean.startsWith('password=[secret]') && !/abc123|hunter/.test(clean), clean);
  }
});

test('секрет AWS в экранированном JSON и под именем из SDK', () => {
  const secret = fake(body.slice(0, 20), body.slice(20, 40));
  for (const name of ['aws_secret_access_key', 'secretAccessKey', 'SecretAccessKey']) {
    for (const text of [`{\\"${name}\\":\\"${secret}\\"}`, `{"${name}": "${secret}"}`, `${name}: '${secret}'`]) {
      assert.equal(redact(text), text.replace(secret, '[secret]'));
    }
  }
});

test('длинные пробелы и слэши не подвешивают', { timeout: 2000 }, () => {
  const spaces = ' '.repeat(100_000);
  const calls = 'token=${a('.repeat(20_000);
  const slashes = '\\'.repeat(100_000);
  for (const text of [spaces, calls, `token${spaces}x`, `token="${slashes}`, `token=\\"${slashes}`]) redact(text);
});

test('повторный вызов ничего не меняет', () => {
  const once = redact(`password=abc123 token="x y" /home/ivan a@b.io ${keys.jwt}`);
  assert.equal(redact(once), once);
});

test('длинный хвост пунктуации и eyJ подряд не подвешивают', () => {
  // `timeout` теста синхронный код не прерывает и не роняет — время меряем сами.
  const started = performance.now();
  const tail = `token=${';'.repeat(100_000)}a`;
  assert.equal(redact(tail), 'token=[secret]');
  for (const text of ['eyJ'.repeat(33_000), `${'eyJ'.repeat(33_000)}.a`, `a.${'eyJ'.repeat(33_000)}`]) {
    assert.equal(redact(text), text);
  }
  assert.ok(performance.now() - started < 2000);
});

test('JWT с eyJ в середине слова вырезается с первого eyJ', () => {
  assert.equal(redact(`x_eyJeyJab.cd.ef y`), 'x_[secret] y');
  assert.equal(redact(`eyJab.eyJcd.ef.gh.ij`), '[secret]');
  assert.equal(redact(`eyJab.cd eyJab..ef`), 'eyJab.cd eyJab..ef');
});

test('незакрытая кавычка: обрезанный текст', () => {
  const cases: [string, string][] = [
    ['password="abc123', 'password="[secret]'],
    ["token='abc 123\nдальше", "token='[secret]\nдальше"],
    ['password="abc\\', 'password="[secret]'],
    ['password=\\"abc1', 'password=\\"[secret]'],
    ['{\\"token\\":\\"abc1\\', '{\\"token\\":\\"[secret]'],
  ];
  for (const [text, expected] of cases) assert.equal(redact(text), expected, text);
});

test('кавычка после password= в коде и тексте не считается значением', () => {
  const samples = ['url.startsWith("token=")', '"token=" + value', 'поле `password=` в форме', 'grep "password=', 'password="$DB_PASSWORD'];
  for (const text of samples) assert.equal(redact(text), text);
});

test('значение без кавычек с обратным слэшем', () => {
  const cases: [string, string][] = [
    ['password=ab\\cd1', 'password=[secret]'],
    ['password=ab\\\\cd1 x', 'password=[secret] x'],
    ['token=abc1\\nдальше', 'token=[secret]\\nдальше'],
    ['token=abc1(\\f(a)', 'token=[secret])'],
    ['token=abc1\\\\nдальше', 'token=[secret]\\\\nдальше'],
    ['{\\"c\\":\\"token=abc1\\"}', '{\\"c\\":\\"token=[secret]\\"}'],
  ];
  for (const [text, expected] of cases) assert.equal(redact(text), expected, text);
});

test('дважды экранированный JSON', () => {
  const nested = (value: string) => JSON.stringify(JSON.stringify(JSON.stringify({ password: value, a: 1 })));
  for (const value of ['abc1', 'ab"cd', 'ab\\cd', 'ab\\', 'ab\ncd']) {
    assert.equal(redact(nested(value)), nested('[secret]'), value);
  }
});

test('пустое значение в кавычках не открывает «незакрытую»', () => {
  const samples = [
    'password=""',
    "token='' дальше",
    'password: "", user: "a"',
    '{"password":"", "a":1}',
    '{\\"password\\":\\"\\",\\"a\\":1}',
    JSON.stringify(JSON.stringify(JSON.stringify({ password: '', a: 1 }))),
    "if (token === '') return;",
    'token=`` + x',
  ];
  for (const text of samples) assert.equal(redact(text), text);
});

test('незакрытая кавычка без значения не прячет следующий секрет в строке', () => {
  const lines = [
    'echo "password=" ; curl ?token=hunter2',
    'grep "password=" .env; export TOKEN=hunter2',
    'поле `password=` в форме, TOKEN=hunter2',
    'url.startsWith("token=") && run(PASSWORD=hunter2)',
    'x.split(\\"token=\\") ; password=hunter2',
    'password="$(curl ?token=hunter2)',
    'password=\\"$(curl ?token=hunter2)',
    'token=$(\\password=hunter2',
    'token=$(\\x(password = hunter2',
  ];
  for (const text of lines) assert.equal(redact(text), text.replace('hunter2', '[secret]'));
});

test('регистр: имя — любой, ссылка в незакрытой кавычке — только заглавные', () => {
  assert.equal(redact('PassWord="abc'), 'PassWord="[secret]');
  assert.equal(redact('password="$ecret1'), 'password="[secret]');
  assert.equal(redact('password=\\"$DB_PASSWORD'), 'password=\\"$DB_PASSWORD');
});

test('закрытое экранированное значение с пробела вырезается', () => {
  assert.equal(redact('password=\\" abc\\"'), 'password=\\"[secret]\\"');
  assert.equal(redact('password=\\"\\\\"hunter2\\"'), 'password=\\"[secret]\\"');
});

test('обрезанное значение с пробела или знака вырезается', () => {
  for (const start of [' ', '\t', ')', ']', '}', ',', ';', '+']) {
    for (const quote of ['"', "'", '`', '\\"']) {
      const clean = redact(`password=${quote}${start}hunter2\nдальше`);
      assert.equal(clean, `password=${quote}[secret]\nдальше`, clean);
    }
  }
  assert.equal(redact('{"password":" abc1'), '{"password":"[secret]');
  assert.equal(redact('{\\"token\\":\\" abc1'), '{\\"token\\":\\"[secret]');
  assert.equal(redact('"a" "token=" + x; password=\' abc1'), '"a" "token=" + x; password=\'[secret]');
  assert.equal(redact('token="+a password=abc1'), 'token="[secret]');
});

test('закрывающая кавычка перед знаком не считается началом значения', () => {
  const samples = [
    'url = "a=1&token="+value;',
    'f("token=", value)',
    '{"cmd":"grep \\"token=\\" file"}',
    'x = "b"\ny = "token=" + z',
    'token=`);',
  ];
  for (const text of samples) assert.equal(redact(text), text);
});

test('кавычка, закрывающая строку с token=, не открывает значение', () => {
  const samples = [
    'curl -d "token="$TOKEN https://x',
    'curl -d "token="$token https://x',
    'curl "https://x/a?token="${TOKEN} -v',
    '"password="$(cat f) --x',
    'if ("token=".length > 0) run()',
    "s.slice('token='.length)",
    'grep "password=">out',
    'grep "password="|wc -l',
    'curl -H "Token: "$TOKEN https://x',
    '{"command":"curl -d \\"token=\\"$TOKEN https://x"}',
    '/token=\\s*(\\w+)/',
    '{"pattern":"password=\\\\s*(\\\\S+)"}',
  ];
  for (const text of samples) assert.equal(redact(text), text);
});

test('кавычка перед следующей строкой не делает переменную значением', () => {
  const samples = [
    'curl -d "token="$TOKEN "https://x"',
    "curl -d 'token='$TOKEN 'https://x'",
    'curl -d "token="$token -H "X: y"',
    'curl -d "password="$(cat f) "$URL"',
    '{"command":"curl -d \\"token=\\"$TOKEN \\"https://x\\""}',
  ];
  for (const text of samples) assert.equal(redact(text), text);

  const p = 'hunter' + '2';
  const secrets: [string, string][] = [
    [`curl -d "token="$TOKEN password=${p} "x"`, 'curl -d "token="$TOKEN password=[secret] "x"'],
    [`{a:"x",password:"$${p} "}`, '{a:"x",password:"[secret]"}'],
    [`a="x",password="$${p} " ; next`, 'a="x",password="[secret]" ; next'],
    [`password="$${p} "x`, 'password="[secret]"x'],
    [`f("a",password="$${p} ".trim())`, 'f("a",password="[secret]".trim())'],
  ];
  for (const [text, clean] of secrets) assert.equal(redact(text), clean);
});

test('после закрывающей кавычки буквальное значение и следующий секрет вырезаются', () => {
  const p = 'hunter' + '2';
  const samples: [string, string][] = [
    [`"token="${p}`, '"token="[secret]'],
    [`don't password='$${p}`, "don't password='[secret]"],
    [`password="$${p} x`, 'password="[secret]'],
    [`grep "password=">out; token=${p}`, 'grep "password=">out; token=[secret]'],
    [`"token=".length; password=${p}`, '"token=".length; password=[secret]'],
    [`token=\\s${p}`, 'token=[secret]'],
  ];
  for (const [text, clean] of samples) assert.equal(redact(text), clean);
});

test('кавычка перед `;` закрывает соседнюю строку и значение не прячет', () => {
  for (const quote of ['"', "'", '`', '\\"']) {
    for (const value of ['$tr0ng' + 'Pass', '.Secret' + '99', '|hunter' + '2']) {
      const text = `x=${quote}a${quote};Password=${quote}${value}`;
      assert.equal(redact(text), `x=${quote}a${quote};Password=${quote}[secret]`, text);
    }
  }
});

test('кавычка соседней строки перед `,`, `&`, `|` значение не прячет', () => {
  const value = '$tr0ng' + 'Pass';
  for (const quote of ['"', "'", '`', '\\"']) {
    for (const sep of [',', '&', '|']) {
      for (const head of [`x=${quote}a b${quote}`, `f(${quote}a${quote}`, `x=${quote}${quote}`, `${quote}a${quote}`]) {
        const text = `${head}${sep}password=${quote}${value}`;
        assert.equal(redact(text), `${head}${sep}password=${quote}[secret]`, text);
      }
    }
  }
});

test('соседняя строка после оператора, с экранированной кавычкой или длинная значение не прячет', () => {
  const value = '$tr0ng' + 'Pass';
  for (const quote of ['"', "'", '`', '\\"']) {
    const heads = [...'+-*?!<>;/%~^.@'].map((sign) => `x${sign}${quote}a${quote}`);
    heads.push(`{job=~${quote}a${quote}`);
    heads.push(`x=${quote}a\\${quote}b${quote}`, `x=${quote}a\\${quote}${quote}`, `x=${quote}${'a '.repeat(500)}${quote}`);
    for (const head of heads) {
      const text = `${head},password=${quote}${value}`;
      assert.equal(redact(text), `${head},password=${quote}[secret]`, text);
    }
  }
});

test('кавычка перед `&`, открывающая строку с token=, значение не открывает', () => {
  const samples = [
    'curl "$URL""&token="$TOKEN -v',
    'url + "&token=".length',
    'f("x", "&token="$TOKEN)',
    'f("", "&token="$TOKEN)',
    'f("x ", "&token="$TOKEN)',
    'url.split(" ", "&token=".length)',
    'f("a=", "&token="$TOKEN)',
    'url.split(",", "&token=".length)',
    'f("a+" , "&token="$TOKEN)',
    'f("(", "&token="$TOKEN)',
  ];
  for (const text of samples) assert.equal(redact(text), text);
  for (const quote of ["'", '`', '\\"']) {
    const text = `f(${quote}x ${quote}, ${quote}&token=${quote}.length)`;
    assert.equal(redact(text), text);
  }
});

test('слитная строка `","` перед `&` значение не прячет', () => {
  const value = '$tr0ng' + 'Pass';
  for (const quote of ['"', "'", '`', '\\"']) {
    const head = `x=${quote},${quote}&password=${quote}`;
    assert.equal(redact(head + value), `${head}[secret]`);
  }
});

test('строка, кончающаяся на `/`, `%`, `~`, `^`, `.`, `@`, не соседняя: код после неё не меняется', () => {
  for (const quote of ['"', "'", '`', '\\"']) {
    for (const sign of '/%~^.@') {
      for (const text of [
        `curl ${quote}$URL${sign}${quote}${quote}&token=${quote}$TOKEN -v`,
        `s.split(${quote}${sign}${quote}, ${quote}&token=${quote}.length)`,
        `f(${quote}a${sign}${quote},${quote}&token=${quote}.length)`,
      ]) {
        assert.equal(redact(text), text, text);
      }
    }
  }
});

test('много незакрытых кавычек подряд не подвешивают', () => {
  const started = performance.now();
  const units = ['token=" ', 'token=\\" ', 'token=" \n', 'token=\\" \n', 'password="$(\n', 'password=\\"$(', 'password=a\\', 'token=\\"\\\\', '"token=" ', '\\', '="a",token="$', '="",token="', '",token="$(', '="a\\"",token="$', '\\",token="$', '\\\\\\",token=\\"$'];
  for (const unit of units) redact(unit.repeat(100_000 / unit.length));
  // Длиннее остальных: без предела длины в `$(…)` на 100k это 0,4 с и в общий срок укладывается.
  redact(`'token='$( `.repeat(40_000));
  assert.ok(performance.now() - started < 2000);
});

test('значение после удвоенных и утроенных кавычек вырезается', () => {
  const cases: [string, string][] = [
    ['password="""hunter2"""', 'password="""[secret]"""'],
    ["token='''hunter2''' x", "token='''[secret]''' x"],
    ['password=""" hunter 2 """', 'password="""[secret]"""'],
    ['password=""hunter2', 'password=""[secret]'],
    ["token = ''hunter2\nдальше", "token = ''[secret]\nдальше"],
    ['password == ""hunter2', 'password == ""[secret]'],
    ['password="""hunter2', 'password="""[secret]'],
  ];
  for (const [text, expected] of cases) {
    assert.equal(redact(text), expected, text);
    assert.equal(redact(expected), expected, expected);
  }
});

test('сравнение и пустая строка в коде не меняются', () => {
  const samples = [
    'if (password == "")',
    "if (token === '') {",
    'if password == "":',
    'x.password=="" || y',
    'if (password == \\"\\")',
    'token = "".join(parts)',
    '<input password=""/>',
    'password="""\n',
    'password=""""""',
    '"run TOKEN=\'\'"}',
  ];
  for (const text of samples) assert.equal(redact(text), text);
});

test('удвоенные кавычки внутри JSON-строки и четыре кавычки подряд', () => {
  const p = ['hun', 'ter2'].join('');
  for (const [open, close] of [
    ['\\"\\"', ''],
    ['\\"\\"', '\\"\\"'],
    ['\\"\\"\\"', '\\"\\"\\"'],
    ['\\"\\"\\"\\"', '\\"\\"\\"\\"'],
    ['\\\\\\"\\\\\\"', '\\\\\\"\\\\\\"'],
    ['""""', '""""'],
    ["''''", "''''"],
  ]) {
    assert.equal(redact(`password=${open}${p}${close}`), `password=${open}[secret]${close}`);
  }
  assert.equal(redact(`{"cmd":"password=\\"\\"${p}\\"\\""}`), '{"cmd":"password=\\"\\"[secret]\\"\\""}');
});

test('пустые удвоенные кавычки внутри JSON-строки и четыре без значения не меняются', () => {
  for (const text of [
    'if (password == \\"\\")',
    'password=\\"\\"',
    '{"cmd":"password=\\"\\""}',
    '{"cmd":"password=\\"\\"\\"\\"\\"\\""}',
    'password=\\"\\"\\nдальше',
    'password=\\\\\\"\\\\\\"\\\\\\\\nдальше',
    'x.password==\\"\\" || y',
    'token = \\"\\".join(parts)',
    'password=""""',
    'password=""""\n',
  ]) {
    assert.equal(redact(text), text);
  }
});

test('много удвоенных кавычек подряд не подвешивают', () => {
  const started = performance.now();
  for (const unit of ['token=""', 'token=""a', 'token=""" ', 'token=""a\\', '"', 'token=\\"\\"', 'token=\\"\\"\\"a', '\\"']) {
    redact(`token=${unit.repeat(100_000 / unit.length)}`);
  }
  assert.ok(performance.now() - started < 2000);
});

test('вырезает непрозрачный токен из Authorization: Bearer', () => {
  const cases: [string, string][] = [
    [fake('curl -H "Authorization: ', 'Bearer 8f3a9c1d2e" x'), 'curl -H "Authorization: Bearer [secret]" x'],
    ['authorization: bearer 1|abc+de/f==', 'authorization: bearer [secret]'],
    ['{"Authorization": "Bearer abc.def"}', '{"Authorization": "Bearer [secret]"}'],
    ['{\\"Authorization\\":\\"Bearer abc123\\"}', '{\\"Authorization\\":\\"Bearer [secret]\\"}'],
    ["headers.set('Authorization', 'Bearer abc123')", "headers.set('Authorization', 'Bearer [secret]')"],
    ["headers['Authorization'] = `Bearer abc123`;", "headers['Authorization'] = `Bearer [secret]`;"],
    ['Proxy-Authorization: Bearer abc123, дальше', 'Proxy-Authorization: Bearer [secret], дальше'],
    ['Authorization: Bearer ${PREFIX}abc123', 'Authorization: Bearer [secret]'],
  ];
  for (const [text, expected] of cases) assert.equal(redact(text), expected, text);
});

test('вырезает пароль в URL', () => {
  const cases: [string, string][] = [
    ['git clone https://user:hunter2@example.com/r.git', 'git clone https://user:[secret]@example.com/r.git'],
    ['postgres://app:p@ss:w0rd@db:5432/x', 'postgres://app:[secret]@db:5432/x'],
    ['redis://:hunter2@localhost', 'redis://:[secret]@localhost'],
    ['"https://u:${P}x@h.io"', '"https://u:[secret]@h.io"'],
    ['redis://a@b:hunter2@localhost', 'redis://a@b:[secret]@localhost'],
    ['postgres://app@srv:hunter2@srv.postgres.database.azure.com/x', 'postgres://app@srv:[secret]@srv.postgres.database.azure.com/x'],
    ['smtp://ivan@example.com:hunter2@smtp.example.com:587', 'smtp://[email]:[secret]@smtp.example.com:587'],
  ];
  for (const [text, expected] of cases) assert.equal(redact(text), expected, text);
});

test('не трогает ссылки на переменные в заголовке и URL, адреса без пароля', () => {
  const samples = [
    'Authorization: Bearer $TOKEN',
    'Authorization: Bearer ${API_TOKEN}',
    'Authorization: Bearer ${{ secrets.DEPLOY }}',
    'Authorization: Bearer $(cat key)',
    'Authorization: Bearer <token>',
    'Authorization: `Bearer ${process.env.API_TOKEN}`',
    'Authorization: `Bearer ${process.env["API_TOKEN"]}`',
    'Authorization: "Bearer " + token',
    'https://x-access-token:${GH}@github.com/a/b',
    'postgres://app:$DB_PASS@db/x',
    'https://user:<password>@host',
    'http://localhost:3000/users/a@b',
    'https://example.com:8080',
    'git+ssh://git@github.com/a/b',
    'ssh://git@example:22/a@b',
    'redis://a@b:$REDIS_PASS@localhost',
  ];
  for (const text of samples) assert.equal(redact(text), text);
});

test('обрезанное значение с экранированной кавычкой внутри вырезается целиком', () => {
  for (const quote of ['"', "'", '`']) {
    for (const value of [`abc1\\${quote}def2`, `\\${quote}def2`, ` abc1\\${quote}def2`, `+abc1\\${quote} def2`]) {
      // `'abc\' x` — закрытое значение: у `'` слэш перед пробелом ничего не экранирует.
      if (quote === "'" && value.endsWith(' def2')) continue;
      const clean = redact(`password=${quote}${value}\nдальше`);
      assert.equal(clean, `password=${quote}[secret]\nдальше`, clean);
    }
  }
  assert.equal(redact('password="abc1\\" def2'), 'password="[secret]');
  assert.equal(redact('{"password":"abc1\\"def2'), '{"password":"[secret]');
  assert.equal(redact('{\\"token\\":\\" abc1\\\\\\"def2'), '{\\"token\\":\\"[secret]');
  assert.equal(redact('password="abc1\\"\nx'), 'password="[secret]"\nx');
});

test("вырезает пароль с ' внутри и из URL с экранированными слэшами", () => {
  const cases: [string, string][] = [
    ["postgres://u:pa'ss@db", 'postgres://u:[secret]@db'],
    ['"postgres://u:pa\'ss@db"', '"postgres://u:[secret]@db"'],
    ["psql 'postgres://u:pa'ss@db'", "psql 'postgres://u:[secret]@db'"],
    ["postgres://u:pa',ss@db", 'postgres://u:[secret]@db'],
    ['https:\\/\\/u:hunter2@h', 'https:\\/\\/u:[secret]@h'],
    ['{"url":"https:\\/\\/u:hunter2@h.io\\/x"}', '{"url":"https:\\/\\/u:[secret]@h.io\\/x"}'],
    ['https:\\\\/\\\\/u:hunter2@h', 'https:\\\\/\\\\/u:[secret]@h'],
  ];
  for (const [text, expected] of cases) assert.equal(redact(text), expected, text);
});

test('не принимает за пароль соседние строки в одинарных кавычках и путь с @', () => {
  const samples = [
    "urls = ['http://localhost:3000','@scope']",
    "url = 'http://host:'+port+'@'",
    'https:\\/\\/example.com:8080\\/users\\/a@b',
    'https:\\/\\/u:${TOKEN}@h',
  ];
  for (const text of samples) assert.equal(redact(text), text);
});

test("различает порт и пароль перед ' в адресе, открытом '", () => {
  const kept = [
    "<a href='http://h:8080'>me@x.com</a>",
    "x='http://h:80'&&'a@b'",
    "urls = ['http://h:80',admin@x]",
    "urls = ['http://h:port','@scope']",
    "a='http://h:${PORT}')||'a@b'",
    "urls = ['http://h:${PORT}',admin@x]",
    "urls = ['http://h:$PORT',admin@x]",
    "x='http://h:80'||mail=='a@b'",
    "<a href='http://h:80'>me@x.com's page</a>",
  ];
  // Почту вырезает своё правило, адрес и порт остаются.
  for (const text of kept) assert.equal(redact(text), text.replace('me@x.com', '[email]'), text);
  const cut: [string, string][] = [
    ["'postgres://u:pa'),ss@db'", "'postgres://u:[secret]@db'"],
    ["'postgres://u:pa',ss@db'", "'postgres://u:[secret]@db'"],
    ["'postgres://u:pa')ss@db'", "'postgres://u:[secret]@db'"],
    ["'postgres://u:1234'ss@db'", "'postgres://u:[secret]@db'"],
    ["'postgres://u:2024'.x@db'", "'postgres://u:[secret]@db'"],
    ...[...'<>&|.:=%'].map((sign): [string, string] => [
      `'postgres://u:7'${sign}x@db:5432/app'`,
      "'postgres://u:[secret]@db:5432/app'",
    ]),
    ["'postgres://u:$abc'.x@db'", "'postgres://u:[secret]@db'"],
    ["'postgres://u:$Pa'=ss@db:5432/app'", "'postgres://u:[secret]@db:5432/app'"],
    ["'postgres://u:${a}'&x@db'", "'postgres://u:[secret]@db'"],
    ["'postgres://u:$abc'+x@db'", "'postgres://u:[secret]@db'"],
  ];
  for (const [text, expected] of cut) assert.equal(redact(text), expected, text);
});

test('вырезает Bearer из заголовка, записанного парой name и value', () => {
  const pair = { name: 'Authorization', value: 'Bearer abc123' };
  const clean = { ...pair, value: 'Bearer [secret]' };
  const shapes = [
    (v: object) => JSON.stringify(v),
    (v: object) => JSON.stringify(v, null, 2),
    (v: object) => JSON.stringify(JSON.stringify(v)),
    (v: object) => JSON.stringify(JSON.stringify(v, null, 2)),
    (v: object) => JSON.stringify(JSON.stringify(JSON.stringify(v))),
  ];
  for (const shape of shapes) assert.equal(redact(shape(pair)), shape(clean));
  assert.equal(
    redact("{ key: 'Authorization', value: 'Bearer abc123' }"),
    "{ key: 'Authorization', value: 'Bearer [secret]' }",
  );
  const ref = '{"name":"Authorization","value":"Bearer ${TOKEN}"}';
  assert.equal(redact(ref), ref);
});

test('много заголовков и адресов подряд не подвешивают', () => {
  const started = performance.now();
  for (const unit of ['authorization"', 'authorization",\\n', "'a://b:'", "a://b:'", "'a://b:1'.@", "'a://b:${", ':\\/\\/', '\\']) {
    redact(unit.repeat(100_000 / unit.length));
    redact(`authorization"${unit.repeat(100_000 / unit.length)}`);
  }
  assert.ok(performance.now() - started < 2000);
});

test('значение с экранированной кавычкой вырезается, даже если его кавычка сочтена закрывающей', () => {
  for (const start of [' ', '\t', ')', ']', '}', ',', ';', '+']) {
    const pairs: [string, string][] = [
      ['"', '\\"'],
      ["'", "\\'"],
      ['`', '\\`'],
      ['\\"', '\\\\\\"'],
    ];
    for (const [quote, inner] of pairs) {
      const head = `${quote} password=${quote}`;
      const clean = redact(`${head}${start}hunter2${inner} x\nдальше`);
      // `'+abc\' x` — закрытое значение: у `'` слэш перед пробелом ничего не экранирует.
      const tail = quote === "'" ? `${inner.slice(1)} x` : '';
      assert.equal(clean, `${head}[secret]${tail}\nдальше`, clean);
    }
  }
});

test('метка после this и self не делает значение кодом', () => {
  const key = ['ghp', 'a1B2'.repeat(9)].join('_');
  for (const word of ['this', 'self']) {
    assert.equal(redact(`password=${word}${key}.hunter2`), 'password=[secret]');
    assert.equal(redact(`password = ${word}${key}.hunter2`), 'password = [secret]');
    assert.equal(redact(`Authorization: Bearer ${word}${key}.hunter2`), 'Authorization: Bearer [secret]');
  }
});
