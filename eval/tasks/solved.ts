// «Решена ли задача»: тесты проекта и скрытые тесты нового поведения на копии итоговых файлов.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * task — папка задачи, result — project/ после прогона; result не меняется. Папка test/ берётся заново
 * из исходного проекта и accept/, и запускаются только её файлы, не скрипт test из package.json итога:
 * тесты и скрипт прогона, переписанные или добавленные за прогон, на ответ не влияют.
 */
export function solved(task: string, result: string): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'solved-'));
  try {
    cpSync(result, dir, { recursive: true });
    rmSync(join(dir, 'test'), { recursive: true, force: true });
    cpSync(join(task, 'project', 'test'), join(dir, 'test'), { recursive: true });
    cpSync(join(task, 'accept'), dir, { recursive: true });
    // Без NODE_TEST_CONTEXT вложенный `node --test` — самостоятельный прогон и честно возвращает код.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    // Вывод не нужен; с трубой зависший дочерний процесс теста держал бы нас и после таймаута.
    const args = ['--test', 'test/**/*.{js,cjs,mjs,ts,cts,mts}'];
    return spawnSync(process.execPath, args, { cwd: dir, env, stdio: 'ignore', timeout: 120_000 }).status === 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
