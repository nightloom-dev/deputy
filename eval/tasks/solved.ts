// «Решена ли задача»: тесты проекта и скрытые тесты нового поведения на копии итоговых файлов.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * task — папка задачи, result — project/ после прогона; result не меняется. Папка test/ берётся заново
 * из исходного проекта и accept/: тесты, переписанные или добавленные за прогон, на ответ не влияют.
 */
export function solved(task: string, result: string): boolean {
  const { test } = JSON.parse(readFileSync(join(task, 'task.json'), 'utf8')) as { test: string };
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
    return spawnSync(test, { cwd: dir, env, shell: true, stdio: 'ignore', timeout: 120_000 }).status === 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
