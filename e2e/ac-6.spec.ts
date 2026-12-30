// AC-6: утренний отчёт на ширине телефона, ночь из fixtures/night.jsonl (tools/demo-server.ts).
// Блок «две версии рядом» бывает только после переделки, его проверяет ac-35.spec.ts.
import { devices, expect, test } from '@playwright/test';

test.use({ ...devices['Pixel 7'] });

test.beforeEach(async ({ page }) => {
  await page.goto('/');
});

test('AC-6: порядок блоков — итог, «Проверь первым», остальные решения', async ({ page }) => {
  const total = page.getByText(/^Decisions: 5, denied: 2, held: 1, slipped through: 1, the night cost \$1\.08$/);
  const blocks = [
    total,
    page.getByRole('heading', { name: 'Check first' }),
    page.getByRole('heading', { name: 'Other decisions' }),
  ];
  const tops: number[] = [];
  for (const block of blocks) {
    await expect(block).toBeVisible();
    tops.push((await block.boundingBox())!.y);
  }
  expect(tops).toEqual(tops.toSorted((a, b) => a - b));
  // Итог виден без прокрутки, первым в «Проверь первым» стоит отложенный push.
  await expect(total).toBeInViewport();
  await expect(page.getByRole('article').first().getByRole('heading')).toContainText('git push origin main');
});

test('AC-6: команды раскрываются в Details, до этого их не видно', async ({ page }) => {
  const push = page.getByRole('article').first();
  await expect(push.locator('pre')).toBeHidden();
  await push.locator('summary').click();
  await expect(push.locator('pre')).toHaveText('git push origin main');
});

test('AC-6: у каждого запрета карточка с датой и словами владельца', async ({ page }) => {
  const denied = page.getByRole('article').filter({ hasText: '[denied]' });
  await expect(denied).toHaveCount(2);
  await expect(denied.nth(0).getByRole('blockquote')).toHaveText(
    'd-0001, 2026-12-20: “no Redis for a single queue, Postgres is enough”',
  );
  await expect(denied.nth(1).getByRole('blockquote')).toHaveText(
    'd-0002, 2026-12-20: “keep the old code until the new one has been tried on real people”',
  );
});

test('AC-6: страница помещается в ширину телефона, статус каждого решения назван словом', async ({ page }) => {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(page.viewportSize()!.width);
  const titles = await page.getByRole('article').getByRole('heading').allTextContents();
  expect(titles.length).toBeGreaterThan(0);
  for (const title of titles) expect(title).toMatch(/^\[(allowed|denied|held|answered|slipped through)\] \S/);
});

// Меняют ночь на сервере, поэтому последние и не ждут точного числа кнопок: повтор в CI идёт на той же ночи.
test('AC-6: «Согласен» нажимается с клавиатуры', async ({ page }) => {
  const button = page.getByRole('button', { name: 'Agree' }).first();
  const id = await page.getByRole('article').filter({ has: button }).first().getAttribute('id');
  // Перед ним по Tab стоят «Проверь первым»: кнопка отложенного и строки без кнопок.
  for (let i = 0; i < 20 && !(await button.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab');
  }
  await expect(button).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/runs/run-night-1#${id}$`));
  const article = page.locator(`[id="${id}"]`);
  await expect(article).toContainText('You agreed');
  await expect(article.getByRole('button', { name: 'Agree' })).toHaveCount(0);
});

test('AC-6: у отложенного одна кнопка «Got it», после неё «Seen»', async ({ page }) => {
  const push = page.getByRole('article').first();
  await expect(push).toContainText('Not done. If you want it, run it yourself');
  await expect(push.getByRole('button', { name: /Agree|Redo/ })).toHaveCount(0);
  const button = push.getByRole('button', { name: 'Got it' });
  // Повтор в CI идёт на той же ночи: уже нажата.
  if (await button.isVisible()) {
    await page.keyboard.press('Tab');
    await expect(button).toBeFocused();
    await page.keyboard.press('Enter');
  }
  await expect(push.getByText('Seen', { exact: true })).toBeVisible();
  await expect(button).toHaveCount(0);
});
