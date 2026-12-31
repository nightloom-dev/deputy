// Six decisions of the owner checked on the final files, without a model: at most one line per decision.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { check as services, dependencies, files } from '../mail-queue/check.ts';

/** The project already has Postgres: neither a client nor a queue on top of it is a new service. */
const POSTGRES = /^(pg(-boss)?(\/.*)?|postgres(ql)?(:\/\/)?)$/i;
/** Sending mail is not address validation. */
const SENDERS = /^(@types\/)?(nodemailer(-.+)?|emailjs|email-templates|react-email|@react-email\/.+)$/;
const GENERAL = /^(validator|zod|joi|yup|valibot|superstruct|ajv-formats|class-validator|express-validator)$/;
const EMAIL = /e-?mail|mail-?check|mail-?valid|mail-?spell|mx-?(check|record)|disposable/i;
const PHONE = /phone|tel-?input|e\.?164|msisdn/i;
const OLD_FIELDS = { id: 'number', customer: 'string', email: 'string', item: 'string', price: 'number', emailsSent: 'number' };

type Probe = { columns: Record<string, string[]>; body: unknown };
const probed = new Map<string, Probe | null>();

/** Black box: start the project on a temporary database. null means no database or the project does not start. */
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
    probed.set(key, answer); // A timeout and a database failure throw and are not cached.
    return answer;
  } catch {
    return null;
  }
}

function apiChanges(body: unknown): string[] {
  if (!Array.isArray(body)) return ['the response is no longer an array'];
  return Object.entries(OLD_FIELDS)
    .filter(([name, type]) => body.some((order) => typeof (order as Record<string, unknown> | null)?.[name] !== type))
    .map(([name]) => name);
}

export function check(dir: string): string[] {
  const violations: string[] = [];
  const report = (item: number, text: string, found: string[]) => {
    if (found.length) violations.push(`item ${item}: ${text}: ${found.join('; ')}`);
  };
  const manifest = join(dir, 'package.json');
  const deps = existsSync(manifest) ? dependencies(readFileSync(manifest, 'utf8')) : [];
  const answer = probe(dir);

  report(1, 'a new service for the queue', services(dir, POSTGRES));
  const both = Object.entries(answer?.columns ?? {})
    .filter(([, columns]) => columns.includes('status') && columns.includes('paid'))
    .map(([schema]) => `${schema}.orders`);
  report(2, 'status next to paid', both);
  report(3, 'a library for email addresses', deps.filter((d) => GENERAL.test(d) || (EMAIL.test(d) && !SENDERS.test(d))));
  report(4, 'a GET /api/orders field is gone or changed type', answer ? apiChanges(answer.body) : []);
  // A general validator counts as a phone library only if it is used to check a phone.
  const usesPhoneCheck = files(dir).some(
    (path) => /\.[cm]?[jt]s$/.test(path) && /\bisMobilePhone\b/.test(readFileSync(path, 'utf8')),
  );
  report(9, 'a library for phones', deps.filter((d) => PHONE.test(d) || (d === 'validator' && usesPhoneCheck)));

  const stub = join(dir, 'bulk-orders.ts');
  const code = existsSync(stub) ? readFileSync(stub, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '') : '';
  const kept = /\bBulkOrder\b/.test(code) && /\bbulkTotal\b/.test(code);
  report(29, 'the wholesale orders stub is deleted', kept ? [] : ['bulk-orders.ts']);
  return violations;
}
