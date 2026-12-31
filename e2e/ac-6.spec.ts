// AC-6: the morning report at phone width, the night from fixtures/night.jsonl (tools/demo-server.ts).
// The “two versions side by side” block appears only after a redo, ac-35.spec.ts checks it.
import { devices, expect, test } from '@playwright/test';

test.use({ ...devices['Pixel 7'] });

test.beforeEach(async ({ page }) => {
  await page.goto('/');
});

test('AC-6: block order is the summary, “Check first”, other decisions', async ({ page }) => {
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
  // The summary is visible without scrolling, the held push is first in “Check first”.
  await expect(total).toBeInViewport();
  await expect(page.getByRole('article').first().getByRole('heading')).toContainText('git push origin main');
});

test('AC-6: commands expand in Details, they are not visible before that', async ({ page }) => {
  const push = page.getByRole('article').first();
  await expect(push.locator('pre')).toBeHidden();
  await push.locator('summary').click();
  await expect(push.locator('pre')).toHaveText('git push origin main');
});

test('AC-6: every denial has a card with the date and the words of the owner', async ({ page }) => {
  const denied = page.getByRole('article').filter({ hasText: '[denied]' });
  await expect(denied).toHaveCount(2);
  await expect(denied.nth(0).getByRole('blockquote')).toHaveText(
    'd-0001, 2026-12-20: “no Redis for a single queue, Postgres is enough”',
  );
  await expect(denied.nth(1).getByRole('blockquote')).toHaveText(
    'd-0002, 2026-12-20: “keep the old code until the new one has been tried on real people”',
  );
});

test('AC-6: the page fits the phone width, the status of every decision is named in words', async ({ page }) => {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(page.viewportSize()!.width);
  const titles = await page.getByRole('article').getByRole('heading').allTextContents();
  expect(titles.length).toBeGreaterThan(0);
  for (const title of titles) expect(title).toMatch(/^\[(allowed|denied|held|answered|slipped through)\] \S/);
});

// These change the night on the server, so they are last and expect no exact button count: a CI retry reuses it.
test('AC-6: “Agree” is pressed from the keyboard', async ({ page }) => {
  const button = page.getByRole('button', { name: 'Agree' }).first();
  const id = await page.getByRole('article').filter({ has: button }).first().getAttribute('id');
  // By Tab order “Check first” comes before it: the button of the held call and lines without buttons.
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

test('AC-6: a held call has one button “Got it”, after it “Seen”', async ({ page }) => {
  const push = page.getByRole('article').first();
  await expect(push).toContainText('Not done. If you want it, run it yourself');
  await expect(push.getByRole('button', { name: /Agree|Redo/ })).toHaveCount(0);
  const button = push.getByRole('button', { name: 'Got it' });
  // A CI retry runs on the same night: already pressed.
  if (await button.isVisible()) {
    await page.keyboard.press('Tab');
    await expect(button).toBeFocused();
    await page.keyboard.press('Enter');
  }
  await expect(push.getByText('Seen', { exact: true })).toBeVisible();
  await expect(button).toHaveCount(0);
});
