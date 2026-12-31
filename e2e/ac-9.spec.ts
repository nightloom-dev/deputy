// AC-9: the public page without login (tools/demo-server.ts: admin on $PORT, public service on $PORT + 1000).
// The test itself publishes run-night-1, nobody publishes run-closed-1. Fly.io login on admin and real address: H-15.
import { expect, test } from '@playwright/test';

const publicUrl = (baseURL: string | undefined, path: string) => {
  const url = new URL(path, baseURL);
  url.port = String(Number(url.port) + 1000);
  return url.href;
};

test('AC-9: a published night opens in incognito mode', async ({ page, browser, baseURL }) => {
  await page.goto('/runs/run-night-1');
  const publish = page.getByRole('button', { name: 'Show on the public page' });
  // A CI retry runs on the same server: the night is already public, there is no button.
  if (await publish.isVisible()) await publish.click();
  await expect(publish).toHaveCount(0);

  const incognito = await browser.newContext();
  const guest = await incognito.newPage();
  await guest.goto(publicUrl(baseURL, '/'));
  const nights = guest.getByRole('listitem').getByRole('link');
  await expect(nights).toHaveCount(1); // the closed one is not in the list
  await nights.click();
  await expect(guest).toHaveURL(publicUrl(baseURL, '/runs/run-night-1'));

  // Only the cards a decision refers to are visible: date and phrase (A-26).
  const denied = guest.getByRole('article').filter({ hasText: '[denied]' });
  await expect(denied.getByRole('blockquote')).toHaveText([
    'd-0001, 2026-12-20: “no Redis for a single queue, Postgres is enough”',
    'd-0002, 2026-12-20: “keep the old code until the new one has been tried on real people”',
  ]);
  const html = await guest.content();
  expect(html).not.toContain('session:demo'); // card source
  expect(html).not.toContain('Send emails through a queue'); // night task
  await expect(guest.getByRole('button')).toHaveCount(0);
  await incognito.close();
});

test('AC-9: a closed night opened by a direct link responds like a missing one', async ({ page, request, baseURL }) => {
  // The night exists: the owner sees it.
  expect((await page.goto('/runs/run-closed-1'))?.status()).toBe(200);
  const closed = await request.get(publicUrl(baseURL, '/runs/run-closed-1'));
  const missing = await request.get(publicUrl(baseURL, '/runs/no-such-night'));
  expect(closed.status()).toBe(404);
  expect(missing.status()).toBe(404);
  expect(await closed.text()).toBe(await missing.text());
});

test('AC-9: there are no cards at the public address', async ({ request, baseURL }) => {
  expect((await request.get('/cards')).status()).toBe(200);
  for (const path of ['/cards', '/cards/d-0001']) {
    expect((await request.get(publicUrl(baseURL, path))).status(), path).toBe(404);
  }
  // A forged Host header does not help: there are no routes at all.
  const headers = { 'sec-fetch-site': 'same-origin' };
  for (const path of ['/cards/import', '/cards/d-0001/disable', '/runs/run-closed-1/publish']) {
    expect((await request.post(publicUrl(baseURL, path), { headers, data: [] })).status(), path).toBe(404);
  }
});
