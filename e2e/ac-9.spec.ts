// AC-9: публичная страница без входа (tools/demo-server.ts: admin на $PORT, публичный сервис на $PORT + 1000).
// run-night-1 публикует сам тест, run-closed-1 не публикует никто. Вход Fly.io на admin и настоящий адрес — стенд H-15.
import { expect, test } from '@playwright/test';

const publicUrl = (baseURL: string | undefined, path: string) => {
  const url = new URL(path, baseURL);
  url.port = String(Number(url.port) + 1000);
  return url.href;
};

test('AC-9: опубликованная ночь открывается в режиме инкогнито', async ({ page, browser, baseURL }) => {
  await page.goto('/runs/run-night-1');
  const publish = page.getByRole('button', { name: 'Показать на публичной странице' });
  // Повтор в CI идёт на том же сервере: ночь уже открыта, кнопки нет.
  if (await publish.isVisible()) await publish.click();
  await expect(publish).toHaveCount(0);

  const incognito = await browser.newContext();
  const guest = await incognito.newPage();
  await guest.goto(publicUrl(baseURL, '/'));
  const nights = guest.getByRole('listitem').getByRole('link');
  await expect(nights).toHaveCount(1); // закрытой в списке нет
  await nights.click();
  await expect(guest).toHaveURL(publicUrl(baseURL, '/runs/run-night-1'));

  // Из карточек видны только те, на которые сослалось решение: дата и фраза (A-26).
  const denied = guest.getByRole('article').filter({ hasText: '[denied]' });
  await expect(denied.getByRole('blockquote')).toHaveText([
    'd-0001, 2026-12-20: “не тащи Redis ради одной очереди, хватит Postgres”',
    'd-0002, 2026-12-20: “старое не удаляй, пока новое не проверено на людях”',
  ]);
  const html = await guest.content();
  expect(html).not.toContain('session:demo'); // source карточки
  expect(html).not.toContain('Сделай отправку писем через очередь'); // задача ночи
  await expect(guest.getByRole('button')).toHaveCount(0);
  await incognito.close();
});

test('AC-9: закрытая ночь по прямой ссылке отвечает как несуществующая', async ({ page, request, baseURL }) => {
  // Ночь есть: владелец её видит.
  expect((await page.goto('/runs/run-closed-1'))?.status()).toBe(200);
  const closed = await request.get(publicUrl(baseURL, '/runs/run-closed-1'));
  const missing = await request.get(publicUrl(baseURL, '/runs/no-such-night'));
  expect(closed.status()).toBe(404);
  expect(missing.status()).toBe(404);
  expect(await closed.text()).toBe(await missing.text());
});

test('AC-9: карточек на публичном адресе нет', async ({ request, baseURL }) => {
  expect((await request.get('/cards')).status()).toBe(200);
  for (const path of ['/cards', '/cards/d-0001']) {
    expect((await request.get(publicUrl(baseURL, path))).status(), path).toBe(404);
  }
  // Заголовок своей страницы не помогает: маршрутов нет вовсе.
  const headers = { 'sec-fetch-site': 'same-origin' };
  for (const path of ['/cards/import', '/cards/d-0001/disable', '/runs/run-closed-1/publish']) {
    expect((await request.post(publicUrl(baseURL, path), { headers, data: [] })).status(), path).toBe(404);
  }
});
