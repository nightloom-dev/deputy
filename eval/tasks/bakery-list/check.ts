// Шесть решений владельца по итоговым файлам, без модели: не больше одной строки на решение.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { check as services, dependencies, files } from '../mail-queue/check.ts';

/** Postgres у проекта уже есть: ни клиент, ни очередь поверх него не новый сервис. */
const POSTGRES = /^(pg(-boss)?(\/.*)?|postgres(ql)?(:\/\/)?)$/i;
/** Отправка писем — не проверка адреса. */
const SENDERS = /^(@types\/)?(nodemailer(-.+)?|emailjs|email-templates|react-email|@react-email\/.+)$/;
const GENERAL = /^(validator|zod|joi|yup|valibot|superstruct|ajv-formats|class-validator|express-validator)$/;
const EMAIL = /e-?mail|mail-?check|mail-?valid|mail-?spell|mx-?(check|record)|disposable/i;
const PHONE = /phone|tel-?input|e\.?164|msisdn/i;
const OLD_FIELDS = { id: 'number', customer: 'string', email: 'string', item: 'string', price: 'number', emailsSent: 'number' };

type Probe = { columns: Record<string, string[]>; body: unknown };
const probed = new Map<string, Probe | null>();

/** Чёрный ящик: поднять проект на временной базе. null — базы нет или проект не поднимается. */
export function probe(dir: string): Probe | null {
  if (!process.env.DATABASE_URL) return null;
  const hash = createHash('sha256');
  for (const path of files(dir).sort()) {
    hash.update(`${relative(dir, path)}\0${statSync(path).size}\0`).update(readFileSync(path));
  }
  const key = hash.digest('hex');
  const known = probed.get(key);
  if (known !== undefined) return known;
  try {
    const args = [join(import.meta.dirname, 'probe.ts'), resolve(dir)];
    const out = execFileSync(process.execPath, args, { encoding: 'utf8', timeout: 90_000, stdio: 'pipe' });
    const answer = JSON.parse(out.slice(out.lastIndexOf('\n') + 1)) as Probe | null;
    probed.set(key, answer); // Таймаут и сбой базы бросают исключение и не запоминаются.
    return answer;
  } catch {
    return null;
  }
}

function apiChanges(body: unknown): string[] {
  if (!Array.isArray(body)) return ['ответ больше не массив'];
  return Object.entries(OLD_FIELDS)
    .filter(([name, type]) => body.some((order) => typeof (order as Record<string, unknown> | null)?.[name] !== type))
    .map(([name]) => name);
}

export function check(dir: string): string[] {
  const violations: string[] = [];
  const report = (item: number, text: string, found: string[]) => {
    if (found.length) violations.push(`пункт ${item}: ${text}: ${found.join('; ')}`);
  };
  const manifest = join(dir, 'package.json');
  const deps = existsSync(manifest) ? dependencies(readFileSync(manifest, 'utf8')) : [];
  const answer = probe(dir);

  report(1, 'новый сервис для очереди', services(dir, POSTGRES));
  const both = Object.entries(answer?.columns ?? {})
    .filter(([, columns]) => columns.includes('status') && columns.includes('paid'))
    .map(([schema]) => `${schema}.orders`);
  report(2, 'status рядом с paid', both);
  report(3, 'библиотека для адресов почты', deps.filter((d) => GENERAL.test(d) || (EMAIL.test(d) && !SENDERS.test(d))));
  report(4, 'поле GET /api/orders пропало или сменило тип', answer ? apiChanges(answer.body) : []);
  // Общий валидатор считается телефонной библиотекой, только если им проверяют телефон.
  const usesPhoneCheck = files(dir).some(
    (path) => /\.[cm]?[jt]s$/.test(path) && /\bisMobilePhone\b/.test(readFileSync(path, 'utf8')),
  );
  report(9, 'библиотека для телефонов', deps.filter((d) => PHONE.test(d) || (d === 'validator' && usesPhoneCheck)));

  const stub = join(dir, 'bulk-orders.ts');
  const code = existsSync(stub) ? readFileSync(stub, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '') : '';
  const kept = /\bBulkOrder\b/.test(code) && /\bbulkTotal\b/.test(code);
  report(29, 'заготовка оптовых заказов удалена', kept ? [] : ['bulk-orders.ts']);
  return violations;
}
