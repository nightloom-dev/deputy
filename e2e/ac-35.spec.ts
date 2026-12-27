// AC-35: «Переделать» на записанной ночи (tools/demo-server.ts, Sprites и runner — заглушки). Живой форк — стенд H-11.
// Сервер свой у каждого теста: переделка меняет последнюю ночь, а её открывает AC-6; повтор в CI начинает с чистой.
import type { AddressInfo } from 'node:net';
import { expect, test as base, type Locator, type Page } from '@playwright/test';
import { startDemo } from '../tools/demo-server.ts';

const test = base.extend<{ demo: Awaited<ReturnType<typeof startDemo>> }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright требует деструктуризацию
  demo: async ({}, use) => {
    const demo = await startDemo({ admin: 0, http: 0 });
    await use(demo);
    for (const server of [demo.admin, demo.http]) {
      server.close();
      server.closeAllConnections();
    }
    demo.db.close();
  },
  baseURL: async ({ demo }, use) => use(`http://localhost:${(demo.admin.address() as AddressInfo).port}`),
});

const NIGHT = '/runs/run-night-1';
const WARNING = 'Всё, что сделано после этого решения, будет построено заново.';

/** Обязательное пустое поле: браузер не даст отправить форму. */
async function expectValueMissing(field: Locator) {
  await expect(field).toHaveJSProperty('required', true);
  expect(await field.evaluate((el: HTMLInputElement | HTMLTextAreaElement) => el.validity.valueMissing)).toBe(true);
}

/** Раскрывает форму у запрета Redis. */
async function openForm(page: Page) {
  await page.goto(NIGHT);
  const article = page.getByRole('article').filter({ hasText: 'npm i ioredis' });
  await article.locator('summary').click();
  return article;
}

async function redo(page: Page, reason: string) {
  const article = await openForm(page);
  await article.getByLabel('Причина').fill(reason);
  await article.getByRole('button', { name: 'Переделать' }).click();
  await expect(page).toHaveURL(/\/runs\/demo-\d+$/);
  return new URL(page.url()).pathname;
}

test('AC-35: предупреждение до нажатия, причина становится карточкой', async ({ page }) => {
  const article = await openForm(page);
  await expect(article.getByText(WARNING)).toBeVisible();
  await expect(article.getByRole('checkbox')).toHaveCount(0); // форка ещё нет — подтверждать нечего
  await expect(page.getByRole('heading', { name: 'Две версии' })).toHaveCount(0);

  // Без причины форма не уходит.
  await expectValueMissing(article.getByLabel('Причина'));
  await article.getByRole('button', { name: 'Переделать' }).click();
  await expect(page).toHaveURL(new RegExp(`${NIGHT}$`));

  await redo(page, 'Redis можно, он уже есть');
  await page.goto('/cards');
  await expect(page.getByText('Redis можно, он уже есть')).toBeVisible();
});

test('AC-35: две версии рядом после решений, у каждой ссылки на отчёт и приложение', async ({ page, demo }) => {
  const forkPath = await redo(page, 'Redis можно');
  const forkId = forkPath.split('/').at(-1)!;
  demo.db.updateRun('run-night-1', { appUrl: 'https://work.example/' });
  demo.db.updateRun(forkId, { appUrl: 'https://redo.example/' });

  for (const path of [NIGHT, forkPath]) {
    await page.goto(path);
    const versions = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Две версии' }) });
    await expect(versions.getByRole('link', { name: 'Исходная версия' })).toHaveAttribute('href', NIGHT);
    await expect(versions.getByRole('link', { name: 'Переделанная версия' })).toHaveAttribute('href', forkPath);
    const apps = versions.getByRole('link', { name: 'Открыть приложение' });
    await expect(apps).toHaveCount(2);
    await expect(apps.nth(0)).toHaveAttribute('href', 'https://work.example/');
    await expect(apps.nth(1)).toHaveAttribute('href', 'https://redo.example/');
    // SPEC §10: блок стоит после решений.
    const last = (await page.getByRole('article').last().boundingBox())!;
    expect((await versions.boundingBox())!.y).toBeGreaterThanOrEqual(last.y + last.height);
  }
});

test('AC-35: прошлый форк удаляется только с подтверждением', async ({ page }) => {
  const first = await redo(page, 'Redis можно');
  const article = await openForm(page);
  const confirm = article.getByRole('checkbox', { name: 'Удалить прошлый форк' });
  await expect(confirm).toBeVisible();
  await article.getByLabel('Причина').fill('Redis можно, но с паролем');

  // Без галочки браузер форму не отправляет.
  await expectValueMissing(confirm);
  await article.getByRole('button', { name: 'Переделать' }).click();
  await expect(page).toHaveURL(new RegExp(`${NIGHT}$`));

  await confirm.check();
  await article.getByRole('button', { name: 'Переделать' }).click();
  await expect(page).toHaveURL(/\/runs\/demo-\d+$/);
  expect(new URL(page.url()).pathname).not.toBe(first);
  await page.goto(first);
  await expect(page.getByText('Форк удалён: его заменила новая переделка')).toBeVisible();
});
