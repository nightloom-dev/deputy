// AC-6: утренний отчёт на ширине телефона, ночь из fixtures/night.jsonl (tools/demo-server.ts).
// Блок «две версии рядом» бывает только после переделки, его проверяет ac-35.spec.ts.
import { devices, expect, test } from '@playwright/test';

test.use({ ...devices['Pixel 7'] });

test.beforeEach(async ({ page }) => {
  await page.goto('/');
});

test('AC-6: порядок блоков — итог, «Проверь первым», остальные решения', async ({ page }) => {
  const total = page.getByText(/^Решений: 5, запретов: 2, отложено: 1, проскочило: 1, ночь стоила \$1\.08$/);
  const blocks = [
    total,
    page.getByRole('heading', { name: 'Проверь первым' }),
    page.getByRole('heading', { name: 'Остальные решения' }),
  ];
  const tops: number[] = [];
  for (const block of blocks) {
    await expect(block).toBeVisible();
    tops.push((await block.boundingBox())!.y);
  }
  expect(tops).toEqual(tops.toSorted((a, b) => a - b));
  // Итог виден без прокрутки, первым в «Проверь первым» стоит отложенный push.
  await expect(total).toBeInViewport();
  await expect(page.getByRole('article').first()).toContainText('git push origin main');
});

test('AC-6: у каждого запрета карточка с датой и словами владельца', async ({ page }) => {
  const denied = page.getByRole('article').filter({ hasText: '[запрещено]' });
  await expect(denied).toHaveCount(2);
  await expect(denied.nth(0).getByRole('blockquote')).toHaveText(
    'd-0001, 20.12.2026: “не тащи Redis ради одной очереди, хватит Postgres”',
  );
  await expect(denied.nth(1).getByRole('blockquote')).toHaveText(
    'd-0002, 20.12.2026: “старое не удаляй, пока новое не проверено на людях”',
  );
});

test('AC-6: страница помещается в ширину телефона, статус каждого решения назван словом', async ({ page }) => {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(page.viewportSize()!.width);
  const titles = await page.getByRole('article').getByRole('heading').allTextContents();
  expect(titles.length).toBeGreaterThan(0);
  for (const title of titles) expect(title).toMatch(/^\[(разрешено|запрещено|отложено|дан ответ|проскочило)\] \S/);
});

// Меняет ночь на сервере, поэтому последний и не ждёт точного числа кнопок: повтор в CI идёт на той же ночи.
test('AC-6: «Согласен» нажимается с клавиатуры', async ({ page }) => {
  const button = page.getByRole('button', { name: 'Согласен' }).first();
  const id = await page.getByRole('article').filter({ has: button }).first().getAttribute('id');
  await page.keyboard.press('Tab');
  await expect(button).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/runs/run-night-1#${id}$`));
  const article = page.locator(`[id="${id}"]`);
  await expect(article).toContainText('Вы согласились');
  await expect(article.getByRole('button', { name: 'Согласен' })).toHaveCount(0);
});
