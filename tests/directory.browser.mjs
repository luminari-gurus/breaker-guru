import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { chromium } from 'playwright-core';

const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png' };

test('directory: save, reload, navigate, edit, handle stale and denied storage', async t => {
  const server = createServer(async (req, res) => {
    const path = req.url === '/' ? '/index.html' : req.url;
    const match = /^\/[a-z-]+\.(html|js|css|png)$/.exec(path);
    if (match) {
      const data = await readFile('dist' + path).catch(() => null);
      if (data) {
        res.setHeader('Content-Type', types[match[1]]);
        return res.end(data);
      }
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 360, height: 740 } });
  context.setDefaultTimeout(5_000);
  const page = await context.newPage();
  const button = (name, tab = page) => tab.getByRole('button', { name, exact: true });
  const submit = async () => {
    await button('Save').click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
  };
  await page.goto(url);
  await button('Add breaker').click();
  await page.getByLabel('Name').fill('Study');
  await page.getByLabel('Panel position').fill('2');
  await submit();
  await page.getByText('Rating unknown').waitFor();
  await button('Add outlet').click();
  await page.getByLabel('Name').fill('West wall');
  await page.getByRole('combobox', { name: 'Breaker', exact: true }).selectOption({ label: '2 · Study' });
  await submit();
  const ids = () => page.locator('article').evaluateAll(rows => rows.map(row => row.id));
  const original = await ids();
  assert.equal(original.length, 2);

  await page.reload();
  await button('2 · Study').click();
  assert.equal(await page.evaluate(() => document.activeElement.id), original[0]);
  await button('West wall').click();
  assert.equal(await page.evaluate(() => document.activeElement.id), original[1]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  const stale = await context.newPage();
  await stale.goto(url);
  await button('Edit breaker: 2 · Study', stale).click();
  await button('Edit breaker: 2 · Study').click();
  await page.getByLabel('Name').fill('Library');
  await page.getByLabel('Rating in amps').fill('15');
  await submit();
  await button('Save', stale).click();
  await stale.getByText(/Not saved.*another tab/).waitFor();
  await page.reload();
  await page.getByText('15 A').waitFor();
  assert.deepEqual(await ids(), original);
  await button('2 · Library').waitFor();

  await button('Edit outlet: West wall').click();
  await page.getByRole('combobox', { name: 'Breaker', exact: true }).selectOption({ label: 'Unassigned' });
  await submit();
  await page.reload();
  await page.getByText('Unassigned').waitFor();
  await page.getByText('No linked outlets').waitFor();

  await page.evaluate(() => {
    Object.defineProperty(window, 'indexedDB', { get() { throw new Error('Storage denied'); } });
  });
  await button('Edit outlet: West wall').click();
  await page.getByLabel('Name').fill('Unsaved draft');
  await button('Save').click();
  await page.getByText(/Not saved.*storage/).waitFor();
  assert.equal(await page.getByLabel('Name').inputValue(), 'Unsaved draft');
  await page.reload();
  await button('Edit outlet: West wall').waitFor();

  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', { get() { throw new Error('Storage denied'); } });
  });
  await page.reload();
  await page.getByText(/Cannot open local data/).waitFor();
  assert.equal(await button('Add outlet').isDisabled(), true);
});
