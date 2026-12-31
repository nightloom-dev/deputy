// AC-35: “Redo” on a recorded night (tools/demo-server.ts, Sprites and runner are stubs). A live fork: stand H-11.
// Each test has its own server: a redo changes the last night, and AC-6 opens it; a CI retry starts clean.
import type { AddressInfo } from 'node:net';
import { expect, test as base, type Locator, type Page } from '@playwright/test';
import { startDemo } from '../tools/demo-server.ts';

const test = base.extend<{ demo: Awaited<ReturnType<typeof startDemo>> }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring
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
const WARNING = 'Everything done after this decision will be built again.';

/** A required field left empty: the browser will not submit the form. */
async function expectValueMissing(field: Locator) {
  await expect(field).toHaveJSProperty('required', true);
  expect(await field.evaluate((el: HTMLInputElement | HTMLTextAreaElement) => el.validity.valueMissing)).toBe(true);
}

/** Opens the form at the Redis denial. */
async function openForm(page: Page) {
  await page.goto(NIGHT);
  const article = page.getByRole('article').filter({ hasText: 'npm i ioredis' });
  await article.locator('summary').click();
  return article;
}

async function redo(page: Page, reason: string) {
  const article = await openForm(page);
  await article.getByLabel('Reason').fill(reason);
  await article.getByRole('button', { name: 'Redo' }).click();
  await expect(page).toHaveURL(/\/runs\/demo-\d+$/);
  return new URL(page.url()).pathname;
}

test('AC-35: a warning before the click, the reason becomes a card', async ({ page }) => {
  const article = await openForm(page);
  await expect(article.getByText(WARNING)).toBeVisible();
  await expect(article.getByRole('checkbox')).toHaveCount(0); // no fork yet, nothing to confirm
  await expect(page.getByRole('heading', { name: 'Two versions' })).toHaveCount(0);

  // Without a reason the form does not submit.
  await expectValueMissing(article.getByLabel('Reason'));
  await article.getByRole('button', { name: 'Redo' }).click();
  await expect(page).toHaveURL(new RegExp(`${NIGHT}$`));

  await redo(page, 'Redis is fine, it is already there');
  await page.goto('/cards');
  await expect(page.getByText('Redis is fine, it is already there')).toBeVisible();
});

test('AC-35: two versions side by side after the decisions, each with links to the report and the app', async ({ page, demo }) => {
  const forkPath = await redo(page, 'Redis is fine');
  const forkId = forkPath.split('/').at(-1)!;
  demo.db.updateRun('run-night-1', { appUrl: 'https://work.example/' });
  demo.db.updateRun(forkId, { appUrl: 'https://redo.example/' });

  for (const path of [NIGHT, forkPath]) {
    await page.goto(path);
    const versions = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Two versions' }) });
    await expect(versions.getByRole('link', { name: 'Original version' })).toHaveAttribute('href', NIGHT);
    await expect(versions.getByRole('link', { name: 'Redone version' })).toHaveAttribute('href', forkPath);
    const apps = versions.getByRole('link', { name: 'Open the app' });
    await expect(apps).toHaveCount(2);
    await expect(apps.nth(0)).toHaveAttribute('href', 'https://work.example/');
    await expect(apps.nth(1)).toHaveAttribute('href', 'https://redo.example/');
    // SPEC §10: the block comes after the decisions.
    const last = (await page.getByRole('article').last().boundingBox())!;
    expect((await versions.boundingBox())!.y).toBeGreaterThanOrEqual(last.y + last.height);
  }
});

test('AC-35: the previous fork is deleted only with confirmation', async ({ page }) => {
  const first = await redo(page, 'Redis is fine');
  const article = await openForm(page);
  const confirm = article.getByRole('checkbox', { name: 'Delete the previous fork' });
  await expect(confirm).toBeVisible();
  await article.getByLabel('Reason').fill('Redis is fine, but with a password');

  // Without the checkbox the browser does not submit the form.
  await expectValueMissing(confirm);
  await article.getByRole('button', { name: 'Redo' }).click();
  await expect(page).toHaveURL(new RegExp(`${NIGHT}$`));

  await confirm.check();
  await article.getByRole('button', { name: 'Redo' }).click();
  await expect(page).toHaveURL(/\/runs\/demo-\d+$/);
  expect(new URL(page.url()).pathname).not.toBe(first);
  await page.goto(first);
  await expect(page.getByText('The fork was deleted: a newer redo replaced it')).toBeVisible();
});
