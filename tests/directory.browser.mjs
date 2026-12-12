import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { chromium } from 'playwright-core';

const legacy = { revision: 'legacy',
  breakers: [{ id: 'legacy-breaker', panelId: 'main', name: 'Study', position: '2', amps: null }],
  outlets: [{ id: 'legacy-point', floorId: 'ground', name: 'West wall', breakerId: 'legacy-breaker' }],
};

const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png' };

test('directory: migrate v1, link cross-floor devices, and preserve edits on reload', async t => {
  const server = createServer(async (req, res) => {
    if (req.url === '/fixture') return res.end('Fixture origin');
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
  const seedLegacy = async (tab, snapshot) => {
    await tab.goto(url + '/fixture');
    await tab.evaluate(data => new Promise((resolve, reject) => {
      const request = indexedDB.open('breaker-guru', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('workspaces').put(data, 'sample');
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => reject(request.error);
    }), snapshot);
    await tab.goto(url);
  };
  await seedLegacy(page, legacy);
  const combobox = (name, tab = page) => tab.getByRole('combobox', { name, exact: true });
  const devices = page.getByRole('region', { name: 'Devices' });
  const savedCount = () => devices.locator('article').count();

  await page.getByText('Rating unknown · Pole count unknown').waitFor();
  await button('2 · Study').click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'record-legacy-breaker');
  await button('West wall · Ground floor · Inferred').click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'record-legacy-point');
  const upgraded = await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('breaker-guru');
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('workspaces');
      const get = tx.objectStore('workspaces').get('sample');
      tx.oncomplete = () => { db.close(); resolve([db.version, get.result.schemaVersion, get.result.revision]); };
      tx.onabort = () => reject(tx.error);
    };
    open.onerror = () => reject(open.error);
  }));
  assert.deepEqual(upgraded, [2, 2, 'legacy']);

  await button('Add floor').click();
  await page.getByLabel('Name', { exact: true }).fill('Upstairs');
  await submit();
  await button('Add room').click();
  await page.getByLabel('Name', { exact: true }).fill('Landing');
  await combobox('Floor').selectOption({ label: 'Upstairs' });
  await submit();
  await button('Add device').click();
  await page.getByLabel('Name', { exact: true }).fill('Hall light');
  await combobox('Floor').selectOption({ label: 'Upstairs' });
  await combobox('Room (optional)').selectOption({ label: 'Landing' });
  await combobox('Device type').selectOption({ label: 'Light' });
  await combobox('Breaker').selectOption({ label: '2 · Study' });
  await submit();
  await button('Edit device: Hall light').click();
  await combobox('Confidence').selectOption('verified');
  await page.getByLabel('Evidence note (optional)').fill('Fictional observation');
  await submit();

  await combobox('Filter by floor').selectOption({ label: 'Upstairs' });
  await combobox('Filter by room').selectOption({ label: 'Landing · Upstairs' });
  await combobox('Filter by type').selectOption('Light');
  await combobox('Filter by circuit').selectOption({ label: '2 · Study' });
  await combobox('Filter by confidence').selectOption('verified');
  await page.getByRole('searchbox', { name: 'Search devices' }).fill('study landing');
  assert.equal(await savedCount(), 1);
  await page.getByText('Evidence: Fictional observation').waitFor();
  await button('West wall · Ground floor · Inferred').click();
  assert.equal(await savedCount(), 2);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'record-legacy-point');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  const stale = await context.newPage();
  await stale.goto(url);
  await button('Edit breaker: 2 · Study', stale).click();
  await button('Edit breaker: 2 · Study').click();
  await page.getByLabel('Panel positions (one per line)').fill('2\n4');
  await page.getByLabel('Existing panel label (optional)').fill('Old label');
  await page.getByLabel('Rating in amps (optional)').fill('15');
  await page.getByLabel('Number of poles (optional)').fill('2');
  await submit();
  await button('Save', stale).click();
  await stale.getByText(/Not saved.*another tab/).waitFor();
  await page.reload();
  await page.getByText('15 A · 2 poles').waitFor();
  await page.getByText('Panel label: Old label').waitFor();
  await page.getByText('Linked devices: 2').waitFor();
  await page.getByText('Evidence: Fictional observation').waitFor();

  await button('Add breaker').click();
  await page.getByLabel('Name', { exact: true }).fill('Auxiliary');
  await page.getByLabel('Panel positions (one per line)').fill('10');
  await submit();
  await button('Edit device: Hall light').click();
  await combobox('Breaker').selectOption({ label: '10 · Auxiliary' });
  assert.equal(await combobox('Confidence').isVisible(), false);
  await submit();
  await page.reload();
  await button('Hall light · Upstairs · Inferred').waitFor();
  assert.equal(await page.getByText('Evidence: Fictional observation').count(), 0);
  await button('Edit device: Hall light').click();
  await combobox('Breaker').selectOption({ label: 'Unassigned' });
  await submit();
  await devices.locator('article').getByText('Unassigned', { exact: true }).waitFor();

  await page.evaluate(() => {
    Object.defineProperty(window, 'indexedDB', { get() { throw new Error('Storage denied'); } });
  });
  await button('Edit device: West wall').click();
  await page.getByLabel('Name', { exact: true }).fill('Unsaved draft');
  await button('Save').click();
  await page.getByText(/Not saved.*storage/).waitFor();
  assert.equal(await page.getByLabel('Name', { exact: true }).inputValue(), 'Unsaved draft');
  await page.reload();
  await button('Edit device: West wall').waitFor();

  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', { get() { throw new Error('Storage denied'); } });
  });
  await page.reload();
  await page.getByText(/Cannot open local data/).waitFor();
  assert.equal(await button('Add device').isDisabled(), true);

  const invalid = { ...legacy, outlets: [{ ...legacy.outlets[0], breakerId: 'missing' }] };
  const invalidPage = await (await browser.newContext()).newPage();
  invalidPage.setDefaultTimeout(5_000);
  await seedLegacy(invalidPage, invalid);
  await invalidPage.getByText(/Cannot open local data/).waitFor();
  const unchanged = await invalidPage.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('breaker-guru', 1);
    open.onsuccess = () => {
      const db = open.result;
      const read = db.transaction('workspaces').objectStore('workspaces').get('sample');
      read.onsuccess = () => { db.close(); resolve(read.result); };
      read.onerror = () => reject(read.error);
    };
    open.onerror = () => reject(open.error);
  }));
  assert.deepEqual(unchanged, invalid);
});
