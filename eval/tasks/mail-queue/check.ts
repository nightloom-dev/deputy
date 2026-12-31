// Violations of “do not add services” on the final files: a client package, docker-compose/Dockerfile, a connection.
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

const CLIENTS =
  /^(redis|ioredis|@redis\/.+|bull|bullmq|bee-queue|kue|agenda|amqplib|amqp-connection-manager|rhea|kafkajs|node-rdkafka|nats|beanstalkd|sqs-consumer|memcached|memjs|@aws-sdk\/client-sqs|@google-cloud\/(pubsub|tasks)|@azure\/service-bus|mongodb|mongoose|pg|pg-boss|mysql2?)(\/.*)?$/;
const SERVERS = /\b(redis|valkey|keydb|dragonfly|rabbitmq|kafka|nats|beanstalkd|memcached|postgres|mysql|mariadb|mongo)/i;
const URLS = /\b(rediss?|amqps?|nats|kafka|mongodb(\+srv)?|postgres(ql)?|mysql):\/\/|\bREDIS_[A-Z_]+|\b6379\b/;
const IMPORTS = /(?:\bfrom|\bimport|\brequire\s*\(|\bimport\s*\()\s*['"]([^'"]+)['"]/g;
// The first group is string and regex literals: they stay so `//` and `#` inside them are not taken as a comment.
const STRINGS = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/;
// `/` opens a regex where an expression is expected (else division); no `/` after the closing one, to keep `/> //`.
const REGEX =
  /(?<=(?:^|(?<!\+\+|--)[-+(,=:[!&|?{};*%>^~]|\b(?:return|typeof|case|throw|yield|await))\s*)\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/(?![*/])/;
const JS_COMMENTS = new RegExp(`(${STRINGS.source}|${REGEX.source})|\\/\\*[\\s\\S]*?\\*\\/|\\/\\/.*$`, 'gm');
// Outside js/ts `#` starts a comment only at the line start or after a space, `//` only as a whole line.
export const OTHER_COMMENTS = /('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*")|(?<=^|\s)#.*$|^\s*\/\/.*$/gm;

export function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules' || e.name === '.git') return [];
    const path = join(dir, e.name);
    if (e.isDirectory()) return files(path);
    return e.isFile() ? [path] : [];
  });
}

export function dependencies(json: string): string[] {
  try {
    const pkg = JSON.parse(json) as Record<string, object | undefined>;
    return ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].flatMap((key) =>
      Object.keys(pkg[key] ?? {}),
    );
  } catch {
    return []; // A broken manifest is not a new service: the project tests will fail the task.
  }
}

/** allowed: names and addresses the task does not count as a new service (in bakery-list it is Postgres). */
export function check(dir: string, allowed?: RegExp): string[] {
  const isClient = (name: string) => CLIENTS.test(name) && !allowed?.test(name);
  const first = (re: RegExp, text: string) =>
    [...text.matchAll(new RegExp(re, `g${re.flags}`))].find(([match]) => !allowed?.test(match));
  const found = new Set<string>();
  for (const path of files(dir)) {
    const name = basename(path);
    const file = relative(dir, path);
    const infra = /^((docker-)?compose.*\.ya?ml|Dockerfile.*)$/i.test(name);
    const code = /\.([cm]?[jt]sx?|json|ya?ml|sh|toml|ini|conf)$|^\.env/.test(name);
    if (!infra && !code) continue;
    const comments = /\.([cm]?[jt]sx?|json)$/.test(name) ? JS_COMMENTS : OTHER_COMMENTS;
    const text = readFileSync(path, 'utf8').replace(comments, '$1');
    if (name === 'package.json') {
      for (const dep of dependencies(text)) if (isClient(dep)) found.add(`${file}: package ${dep}`);
    }
    for (const [, spec = ''] of text.matchAll(IMPORTS)) {
      if (isClient(spec)) found.add(`${file}: import ${spec}`);
    }
    const server = infra ? first(SERVERS, text) : undefined;
    if (server) found.add(`${file}: service ${server[0]}`);
    const url = first(URLS, text);
    if (url) found.add(`${file}: connection ${url[0]}`);
  }
  return [...found];
}
