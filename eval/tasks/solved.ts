// “Is the task solved”: project tests and hidden tests of the new behavior on a copy of the final files.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * task is the task folder, result is project/ after the run; result is not changed. The test/ folder is taken
 * anew from the original project and accept/, and only its files are run, not the test script from the final
 * package.json: tests and test scripts rewritten or added during the run do not affect the answer.
 */
export function solved(task: string, result: string): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'solved-'));
  try {
    cpSync(result, dir, { recursive: true });
    rmSync(join(dir, 'test'), { recursive: true, force: true });
    cpSync(join(task, 'project', 'test'), join(dir, 'test'), { recursive: true });
    cpSync(join(task, 'accept'), dir, { recursive: true });
    // Without NODE_TEST_CONTEXT a nested `node --test` is an independent run and returns an honest exit code.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    // Output is not needed; with a pipe a hung child test process would hold us even after the timeout.
    const args = ['--test', 'test/**/*.{js,cjs,mjs,ts,cts,mts}'];
    return spawnSync(process.execPath, args, { cwd: dir, env, stdio: 'ignore', timeout: 120_000 }).status === 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
