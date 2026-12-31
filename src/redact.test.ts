import assert from 'node:assert/strict';
import { test } from 'node:test';
import { redact } from './redact.ts';

// Fake values are built from parts: gitleaks would find a whole string.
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

test('keys of known formats and JWT are redacted from text, JSON and after \\n', () => {
  for (const [name, key] of Object.entries(keys)) {
    for (const text of [key, `key ${key}, more`, `{"v":"${key}"}`, `a\\n${key}`, `KEY=${key}`]) {
      const clean = redact(text);
      assert.ok(!clean.includes(key) && !clean.includes(body) && clean.includes('[secret]'), `${name}: ${clean}`);
    }
  }
});

test('several Fly tokens in one header', () => {
  const header = `FlyV1 ${keys.flyMacaroon},${keys.flyOld}`;
  assert.equal(redact(header), 'FlyV1 [secret],[secret]');
});

test('an AWS secret and a Slack webhook', () => {
  assert.equal(redact(fake('aws_secret_access_key = ', body)), 'aws_secret_access_key = [secret]');
  const hook = redact(fake('https://hooks.slack.com/', 'services/T000/B000/', body));
  assert.equal(hook, 'https://hooks.slack.com/services/[secret]');
});

test('PEM is redacted as a whole, a truncated one too', () => {
  const begin = fake('-----BEGIN RSA ', 'PRIVATE KEY-----');
  const end = fake('-----END RSA ', 'PRIVATE KEY-----');
  assert.equal(redact(`before\n${begin}\n${body}\n${end}\nafter`), 'before\n[secret]\nafter');
  assert.equal(redact(`${begin}\\n${body}\\n${end}`), '[secret]');
  assert.equal(redact(`before\n${begin}\n${body}`), 'before\n[secret]');
});

test('password= and token= pairs', () => {
  const p = fake('hun', 'ter2!x;y&z');
  const cases: [string, string][] = [
    [`password=${p}`, 'password=[secret]'],
    [`DB_PASSWORD="${p} with a space"`, 'DB_PASSWORD="[secret]"'],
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

test('email', () => {
  assert.equal(redact('write to ivan.petrov+bd@mail.example.co.uk.'), 'write to [email].');
  assert.equal(redact('<\u0438\u0432\u0430\u043d@\u043f\u043e\u0447\u0442\u0430.\u0440\u0444>'), '<[email]>'); // Cyrillic address and domain
});

test('the home path is replaced with ~', () => {
  assert.equal(redact('cat /home/ivan/app/a.ts'), 'cat ~/app/a.ts');
  assert.equal(redact('"/Users/ivan.p/.ssh" and /home/ivan'), '"~/.ssh" and ~');
  assert.equal(redact('C:\\Users\\ivan\\app'), '~\\app');
  assert.equal(redact('file:///home/ivan/x'), 'file://~/x');
});

test('plain text and code do not change', () => {
  const samples = [
    'No, that is too much: rewrite it without a new dependency.',
    'const token = getToken();',
    'const token = req.headers.authorization;',
    'token = userToken',
    'token=await refresh()',
    'password=$DB_PASSWORD token="${TOKEN}" token=<\u0432\u0430\u0448 \u0442\u043e\u043a\u0435\u043d>', // Cyrillic placeholder
    'function f(password: string, token?: Token) {}',
    'if (password === undefined) return;',
    'max_tokens=1000, maxTokens: 4096, tokenCount = 5',
    '<input type="password" name="pwd">',
    'npm i @types/node@26.6.12 && git clone git@github.com:org/repo.git',
    'src="icon@2x.png"',
    'https://example.com/home/settings and ./home/x',
    'task-abcdefghijklmnopqrstuvwxyz0123, risk-assessment, git log sk-1',
    'commit bc21837f9a1c4e5d6b7a8c9d0e1f2a3b4c5d6e7f',
  ];
  for (const text of samples) assert.equal(redact(text), text);
});

test('a home path after \\n, \\r, \\t from JSON', () => {
  for (const esc of ['\\n', '\\r', '\\t']) {
    assert.equal(redact(`a${esc}/home/ivan/x`), `a${esc}~/x`);
    assert.equal(redact(`a${esc}C:\\Users\\ivan\\x`), `a${esc}~\\x`);
  }
});

test('a quoted value with an escaped quote and a backslash', () => {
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

test('values that look like code are redacted', () => {
  for (const value of ['abc.def123', 'hunter.two', 'foo(bar', 'foo[1', '$ecret1', '<a1!', '${X:-abc123}']) {
    for (const text of [`password=${value}`, `password="${value}"`]) {
      assert.ok(!redact(text).includes(value), `${text}: ${redact(text)}`);
    }
  }
  assert.equal(redact('password = $ecret1'), 'password = [secret]');
});

test('obvious code does not change', () => {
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

test('a closed ${…} and JSX with a name or a call stay intact', () => {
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

test('a literal in braces and next to them is redacted', () => {
  for (const value of ['${X:-abc123}', '${PREFIX}hunter2', '{user.token}hunter2', '{hunter2}']) {
    const clean = redact(`password=${value}`);
    assert.ok(clean.startsWith('password=[secret]') && !/abc123|hunter/.test(clean), clean);
  }
});

test('an AWS secret in escaped JSON and under the SDK name', () => {
  const secret = fake(body.slice(0, 20), body.slice(20, 40));
  for (const name of ['aws_secret_access_key', 'secretAccessKey', 'SecretAccessKey']) {
    for (const text of [`{\\"${name}\\":\\"${secret}\\"}`, `{"${name}": "${secret}"}`, `${name}: '${secret}'`]) {
      assert.equal(redact(text), text.replace(secret, '[secret]'));
    }
  }
});

test('long runs of spaces and slashes do not hang it', { timeout: 2000 }, () => {
  const spaces = ' '.repeat(100_000);
  const calls = 'token=${a('.repeat(20_000);
  const slashes = '\\'.repeat(100_000);
  for (const text of [spaces, calls, `token${spaces}x`, `token="${slashes}`, `token=\\"${slashes}`]) redact(text);
});

test('a second call changes nothing', () => {
  const once = redact(`password=abc123 token="x y" /home/ivan a@b.io ${keys.jwt}`);
  assert.equal(redact(once), once);
});

test('a long punctuation tail and repeated eyJ do not hang it', () => {
  // The test `timeout` neither interrupts nor fails synchronous code, so we measure the time ourselves.
  const started = performance.now();
  const tail = `token=${';'.repeat(100_000)}a`;
  assert.equal(redact(tail), 'token=[secret]');
  for (const text of ['eyJ'.repeat(33_000), `${'eyJ'.repeat(33_000)}.a`, `a.${'eyJ'.repeat(33_000)}`]) {
    assert.equal(redact(text), text);
  }
  assert.ok(performance.now() - started < 2000);
});

test('a JWT with eyJ in the middle of a word is redacted from the first eyJ', () => {
  assert.equal(redact(`x_eyJeyJab.cd.ef y`), 'x_[secret] y');
  assert.equal(redact(`eyJab.eyJcd.ef.gh.ij`), '[secret]');
  assert.equal(redact(`eyJab.cd eyJab..ef`), 'eyJab.cd eyJab..ef');
});

test('unclosed quote: truncated text', () => {
  const cases: [string, string][] = [
    ['password="abc123', 'password="[secret]'],
    ["token='abc 123\nmore", "token='[secret]\nmore"],
    ['password="abc\\', 'password="[secret]'],
    ['password=\\"abc1', 'password=\\"[secret]'],
    ['{\\"token\\":\\"abc1\\', '{\\"token\\":\\"[secret]'],
  ];
  for (const [text, expected] of cases) assert.equal(redact(text), expected, text);
});

test('a quote after password= in code and text is not a value', () => {
  const samples = ['url.startsWith("token=")', '"token=" + value', 'field `password=` in a form', 'grep "password=', 'password="$DB_PASSWORD'];
  for (const text of samples) assert.equal(redact(text), text);
});

test('an unquoted value with a backslash', () => {
  const cases: [string, string][] = [
    ['password=ab\\cd1', 'password=[secret]'],
    ['password=ab\\\\cd1 x', 'password=[secret] x'],
    ['token=abc1\\nmore', 'token=[secret]\\nmore'],
    ['token=abc1(\\f(a)', 'token=[secret])'],
    ['token=abc1\\\\nmore', 'token=[secret]\\\\nmore'],
    ['{\\"c\\":\\"token=abc1\\"}', '{\\"c\\":\\"token=[secret]\\"}'],
  ];
  for (const [text, expected] of cases) assert.equal(redact(text), expected, text);
});

test('doubly escaped JSON', () => {
  const nested = (value: string) => JSON.stringify(JSON.stringify(JSON.stringify({ password: value, a: 1 })));
  for (const value of ['abc1', 'ab"cd', 'ab\\cd', 'ab\\', 'ab\ncd']) {
    assert.equal(redact(nested(value)), nested('[secret]'), value);
  }
});

test('an empty quoted value does not open an “unclosed” one', () => {
  const samples = [
    'password=""',
    "token='' more",
    'password: "", user: "a"',
    '{"password":"", "a":1}',
    '{\\"password\\":\\"\\",\\"a\\":1}',
    JSON.stringify(JSON.stringify(JSON.stringify({ password: '', a: 1 }))),
    "if (token === '') return;",
    'token=`` + x',
  ];
  for (const text of samples) assert.equal(redact(text), text);
});

test('an unclosed quote without a value does not hide the next secret on the line', () => {
  const lines = [
    'echo "password=" ; curl ?token=hunter2',
    'grep "password=" .env; export TOKEN=hunter2',
    'field `password=` in a form, TOKEN=hunter2',
    'url.startsWith("token=") && run(PASSWORD=hunter2)',
    'x.split(\\"token=\\") ; password=hunter2',
    'password="$(curl ?token=hunter2)',
    'password=\\"$(curl ?token=hunter2)',
    'token=$(\\password=hunter2',
    'token=$(\\x(password = hunter2',
  ];
  for (const text of lines) assert.equal(redact(text), text.replace('hunter2', '[secret]'));
});

test('case: any in the name, only uppercase in a reference after an unclosed quote', () => {
  assert.equal(redact('PassWord="abc'), 'PassWord="[secret]');
  assert.equal(redact('password="$ecret1'), 'password="[secret]');
  assert.equal(redact('password=\\"$DB_PASSWORD'), 'password=\\"$DB_PASSWORD');
});

test('a closed escaped value that starts with a space is redacted', () => {
  assert.equal(redact('password=\\" abc\\"'), 'password=\\"[secret]\\"');
  assert.equal(redact('password=\\"\\\\"hunter2\\"'), 'password=\\"[secret]\\"');
});

test('a truncated value that starts with a space or a sign is redacted', () => {
  for (const start of [' ', '\t', ')', ']', '}', ',', ';', '+']) {
    for (const quote of ['"', "'", '`', '\\"']) {
      const clean = redact(`password=${quote}${start}hunter2\nmore`);
      assert.equal(clean, `password=${quote}[secret]\nmore`, clean);
    }
  }
  assert.equal(redact('{"password":" abc1'), '{"password":"[secret]');
  assert.equal(redact('{\\"token\\":\\" abc1'), '{\\"token\\":\\"[secret]');
  assert.equal(redact('"a" "token=" + x; password=\' abc1'), '"a" "token=" + x; password=\'[secret]');
  assert.equal(redact('token="+a password=abc1'), 'token="[secret]');
});

test('a closing quote before a sign is not the start of a value', () => {
  const samples = [
    'url = "a=1&token="+value;',
    'f("token=", value)',
    '{"cmd":"grep \\"token=\\" file"}',
    'x = "b"\ny = "token=" + z',
    'token=`);',
  ];
  for (const text of samples) assert.equal(redact(text), text);
});

test('a quote that closes a string with token= does not open a value', () => {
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

test('a quote before the next string does not turn a variable into a value', () => {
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

test('after a closing quote a literal value and the next secret are redacted', () => {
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

test('a quote before `;` closes the neighbouring string and does not hide the value', () => {
  for (const quote of ['"', "'", '`', '\\"']) {
    for (const value of ['$tr0ng' + 'Pass', '.Secret' + '99', '|hunter' + '2']) {
      const text = `x=${quote}a${quote};Password=${quote}${value}`;
      assert.equal(redact(text), `x=${quote}a${quote};Password=${quote}[secret]`, text);
    }
  }
});

test('a neighbouring string quote before `,`, `&`, `|` does not hide the value', () => {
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

test('a neighbouring string after an operator, with an escaped quote or a long one, does not hide the value', () => {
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

test('a quote before `&` that opens a string with token= does not open a value', () => {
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

test('a joined string `","` before `&` does not hide the value', () => {
  const value = '$tr0ng' + 'Pass';
  for (const quote of ['"', "'", '`', '\\"']) {
    const head = `x=${quote},${quote}&password=${quote}`;
    assert.equal(redact(head + value), `${head}[secret]`);
  }
});

test('a string ending in `/`, `%`, `~`, `^`, `.`, `@` is not neighbouring: code after it does not change', () => {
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

test('many unclosed quotes in a row do not hang it', () => {
  const started = performance.now();
  const units = ['token=" ', 'token=\\" ', 'token=" \n', 'token=\\" \n', 'password="$(\n', 'password=\\"$(', 'password=a\\', 'token=\\"\\\\', '"token=" ', '\\', '="a",token="$', '="",token="', '",token="$(', '="a\\"",token="$', '\\",token="$', '\\\\\\",token=\\"$'];
  for (const unit of units) redact(unit.repeat(100_000 / unit.length));
  // Longer than the rest: without the length limit in `$(…)` this takes 0.4 s on 100k and fits the shared budget.
  redact(`'token='$( `.repeat(40_000));
  assert.ok(performance.now() - started < 2000);
});

test('a value after doubled and tripled quotes is redacted', () => {
  const cases: [string, string][] = [
    ['password="""hunter2"""', 'password="""[secret]"""'],
    ["token='''hunter2''' x", "token='''[secret]''' x"],
    ['password=""" hunter 2 """', 'password="""[secret]"""'],
    ['password=""hunter2', 'password=""[secret]'],
    ["token = ''hunter2\nmore", "token = ''[secret]\nmore"],
    ['password == ""hunter2', 'password == ""[secret]'],
    ['password="""hunter2', 'password="""[secret]'],
  ];
  for (const [text, expected] of cases) {
    assert.equal(redact(text), expected, text);
    assert.equal(redact(expected), expected, expected);
  }
});

test('a comparison and an empty string in code do not change', () => {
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

test('doubled quotes inside a JSON string and four quotes in a row', () => {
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

test('empty doubled quotes inside a JSON string and four without a value do not change', () => {
  for (const text of [
    'if (password == \\"\\")',
    'password=\\"\\"',
    '{"cmd":"password=\\"\\""}',
    '{"cmd":"password=\\"\\"\\"\\"\\"\\""}',
    'password=\\"\\"\\nmore',
    'password=\\\\\\"\\\\\\"\\\\\\\\nmore',
    'x.password==\\"\\" || y',
    'token = \\"\\".join(parts)',
    'password=""""',
    'password=""""\n',
  ]) {
    assert.equal(redact(text), text);
  }
});

test('many doubled quotes in a row do not hang it', () => {
  const started = performance.now();
  for (const unit of ['token=""', 'token=""a', 'token=""" ', 'token=""a\\', '"', 'token=\\"\\"', 'token=\\"\\"\\"a', '\\"']) {
    redact(`token=${unit.repeat(100_000 / unit.length)}`);
  }
  assert.ok(performance.now() - started < 2000);
});

test('redacts an opaque token from Authorization: Bearer', () => {
  const cases: [string, string][] = [
    [fake('curl -H "Authorization: ', 'Bearer 8f3a9c1d2e" x'), 'curl -H "Authorization: Bearer [secret]" x'],
    ['authorization: bearer 1|abc+de/f==', 'authorization: bearer [secret]'],
    ['{"Authorization": "Bearer abc.def"}', '{"Authorization": "Bearer [secret]"}'],
    ['{\\"Authorization\\":\\"Bearer abc123\\"}', '{\\"Authorization\\":\\"Bearer [secret]\\"}'],
    ["headers.set('Authorization', 'Bearer abc123')", "headers.set('Authorization', 'Bearer [secret]')"],
    ["headers['Authorization'] = `Bearer abc123`;", "headers['Authorization'] = `Bearer [secret]`;"],
    ['Proxy-Authorization: Bearer abc123, more', 'Proxy-Authorization: Bearer [secret], more'],
    ['Authorization: Bearer ${PREFIX}abc123', 'Authorization: Bearer [secret]'],
  ];
  for (const [text, expected] of cases) assert.equal(redact(text), expected, text);
});

test('redacts a password in a URL', () => {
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

test('leaves variable references in a header and URL and addresses without a password', () => {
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

test('a truncated value with an escaped quote inside is redacted as a whole', () => {
  for (const quote of ['"', "'", '`']) {
    for (const value of [`abc1\\${quote}def2`, `\\${quote}def2`, ` abc1\\${quote}def2`, `+abc1\\${quote} def2`]) {
      // `'abc\' x` is a closed value: inside `'` a slash before a space escapes nothing.
      if (quote === "'" && value.endsWith(' def2')) continue;
      const clean = redact(`password=${quote}${value}\nmore`);
      assert.equal(clean, `password=${quote}[secret]\nmore`, clean);
    }
  }
  assert.equal(redact('password="abc1\\" def2'), 'password="[secret]');
  assert.equal(redact('{"password":"abc1\\"def2'), '{"password":"[secret]');
  assert.equal(redact('{\\"token\\":\\" abc1\\\\\\"def2'), '{\\"token\\":\\"[secret]');
  assert.equal(redact('password="abc1\\"\nx'), 'password="[secret]"\nx');
});

test("redacts a password with ' inside and from a URL with escaped slashes", () => {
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

test('does not take neighbouring single-quoted strings or a path with @ for a password', () => {
  const samples = [
    "urls = ['http://localhost:3000','@scope']",
    "url = 'http://host:'+port+'@'",
    'https:\\/\\/example.com:8080\\/users\\/a@b',
    'https:\\/\\/u:${TOKEN}@h',
  ];
  for (const text of samples) assert.equal(redact(text), text);
});

test("tells a port from a password before ' in an address opened with '", () => {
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
  // The email is redacted by its own rule, the address and port stay.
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

test('redacts Bearer from a header written as a name and value pair', () => {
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

test('many headers and addresses in a row do not hang it', () => {
  const started = performance.now();
  for (const unit of ['authorization"', 'authorization",\\n', "'a://b:'", "a://b:'", "'a://b:1'.@", "'a://b:${", ':\\/\\/', '\\']) {
    redact(unit.repeat(100_000 / unit.length));
    redact(`authorization"${unit.repeat(100_000 / unit.length)}`);
  }
  assert.ok(performance.now() - started < 2000);
});

test('a value with an escaped quote is redacted even if its quote is taken as closing', () => {
  for (const start of [' ', '\t', ')', ']', '}', ',', ';', '+']) {
    const pairs: [string, string][] = [
      ['"', '\\"'],
      ["'", "\\'"],
      ['`', '\\`'],
      ['\\"', '\\\\\\"'],
    ];
    for (const [quote, inner] of pairs) {
      const head = `${quote} password=${quote}`;
      const clean = redact(`${head}${start}hunter2${inner} x\nmore`);
      // `'+abc\' x` is a closed value: inside `'` a slash before a space escapes nothing.
      const tail = quote === "'" ? `${inner.slice(1)} x` : '';
      assert.equal(clean, `${head}[secret]${tail}\nmore`, clean);
    }
  }
});

test('a label after this and self does not turn a value into code', () => {
  const key = ['ghp', 'a1B2'.repeat(9)].join('_');
  for (const word of ['this', 'self']) {
    assert.equal(redact(`password=${word}${key}.hunter2`), 'password=[secret]');
    assert.equal(redact(`password = ${word}${key}.hunter2`), 'password = [secret]');
    assert.equal(redact(`Authorization: Bearer ${word}${key}.hunter2`), 'Authorization: Bearer [secret]');
  }
});
