import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function createStore(dataDir, name) {
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, `${name}.json`);
  return {
    read: () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []),
    write(rows) {
      writeFileSync(`${file}.tmp`, JSON.stringify(rows));
      renameSync(`${file}.tmp`, file);
    },
  };
}
