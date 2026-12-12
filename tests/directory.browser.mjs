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

test('directory: migrate, link and preview cross-floor edits, and preserve data on reload', async t => {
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

  await button('Add device').click();
  await page.getByLabel('Name', { exact: true }).fill('Lower outlet');
  await submit();
  const check = name => page.getByRole('checkbox', { name: new RegExp('Select ' + name + ' on') });
  await check('West wall').focus();
  await page.keyboard.press('Space');
  await check('Hall light').check();
  await check('Lower outlet').check();
  await button('Review bulk assignment').click();
  const review = page.getByRole('dialog', { name: 'Review bulk assignment' });
  await review.getByText(/West wall.*Already assigned to 2, 4 · Study/).waitFor();
  assert.equal(await review.getByRole('button', { name: 'Assign devices' }).isDisabled(), true);
  await page.keyboard.press('Escape');
  await review.waitFor({ state: 'hidden' });
  assert.equal(await check('West wall').isChecked(), true);
  await check('West wall').uncheck();
  await combobox('Filter by floor').selectOption({ label: 'Upstairs' });
  await page.getByText('2 selected · 1 hidden by filters').waitFor();
  await button('Review bulk assignment').click();
  await combobox('Destination breaker').selectOption({ label: '10 · Auxiliary' });
  await review.getByText('Hall light · Upstairs · Landing', { exact: true }).waitFor();
  await review.getByText('Lower outlet · Ground floor', { exact: true }).waitFor();
  await review.getByText('2 devices will be linked as inferred to 10 · Auxiliary.').waitFor();
  await review.getByRole('button', { name: 'Cancel', exact: true }).click();
  await review.waitFor({ state: 'hidden' });
  await devices.locator('article').getByText('Unassigned', { exact: true }).waitFor();

  await button('Review bulk assignment').click();
  await combobox('Destination breaker').selectOption({ label: '10 · Auxiliary' });
  await stale.reload();
  await button('Edit breaker: 2, 4 · Study', stale).click();
  await stale.getByLabel('Existing panel label (optional)').fill('Updated in a second tab');
  await button('Save', stale).click();
  await stale.getByRole('dialog').waitFor({ state: 'hidden' });
  await review.getByRole('button', { name: 'Assign devices' }).click();
  await review.getByText(/Not saved.*another tab/).waitFor();
  assert.equal(await combobox('Destination breaker').isDisabled(), true);
  await page.reload();
  await button('Edit device: Lower outlet').waitFor();
  assert.equal(await devices.locator('article').getByText('Unassigned', { exact: true }).count(), 2);
  await check('Lower outlet').check();
  await check('Hall light').check();
  await button('Review bulk assignment').click();
  await combobox('Destination breaker').selectOption({ label: '10 · Auxiliary' });
  await review.getByRole('button', { name: 'Assign devices' }).focus();
  await page.keyboard.press('Enter');
  await review.waitFor({ state: 'hidden' });
  await page.reload();
  await button('Hall light · Upstairs · Inferred').waitFor();
  await button('Lower outlet · Ground floor · Inferred').waitFor();

  await button('Delete breaker: 10 · Auxiliary').click();
  const deletion = page.getByRole('dialog', { name: 'Delete breaker?' });
  await deletion.getByText('Hall light · Upstairs · Landing · Inferred').waitFor();
  await deletion.getByText('Lower outlet · Ground floor · Inferred').waitFor();
  await page.keyboard.press('Escape');
  await deletion.waitFor({ state: 'hidden' });
  await button('Delete breaker: 10 · Auxiliary').click();
  await page.evaluate(() => {
    Object.defineProperty(window, 'indexedDB', { configurable: true, get() { throw new Error('Storage denied'); } });
  });
  await deletion.getByRole('button', { name: 'Delete breaker', exact: true }).click();
  await deletion.getByText(/Not saved.*No changes were applied/).waitFor();
  await page.reload();
  await button('Hall light · Upstairs · Inferred').waitFor();
  await button('Lower outlet · Ground floor · Inferred').waitFor();
  await button('Delete breaker: 10 · Auxiliary').click();
  await deletion.getByRole('button', { name: 'Delete breaker', exact: true }).click();
  await deletion.waitFor({ state: 'hidden' });
  await page.reload();
  await button('Edit device: Hall light').waitFor();
  await button('Edit device: Lower outlet').waitFor();
  assert.equal(await devices.locator('article').getByText('Unassigned', { exact: true }).count(), 2);
  assert.equal(await button('Delete breaker: 10 · Auxiliary').count(), 0);
  await button('West wall · Ground floor · Inferred').waitFor();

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

  // An overflowing preview opens at the decision heading, not at Delete.
  const tallPage = await (await browser.newContext({ viewport: { width: 360, height: 640 } })).newPage();
  tallPage.setDefaultTimeout(5_000);
  await seedLegacy(tallPage, { ...legacy, outlets: Array.from({ length: 30 }, (_, index) => ({
    id: 'long-' + index, name: 'Fixture ' + String(index + 1).padStart(2, '0'),
    floorId: 'ground', breakerId: 'legacy-breaker',
  })) });
  const longPreview = tallPage.getByRole('dialog', { name: 'Delete breaker?' });
  const openLongPreview = () => button('Delete breaker: 2 · Study', tallPage).click();
  const assertStartsAtPreview = async () => {
    const heading = longPreview.getByRole('heading', { name: 'Delete breaker?' });
    const first = longPreview.getByText('Fixture 01 · Ground floor · Inferred', { exact: true });
    assert.equal(await longPreview.evaluate(element => element.scrollHeight > element.clientHeight), true);
    assert.equal(await longPreview.evaluate(element => element.scrollTop), 0);
    assert.equal(await heading.evaluate(element => document.activeElement === element), true);
    const visibleInPreview = element => {
      const parent = element.closest('dialog').getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      return rect.top >= parent.top && rect.bottom <= parent.bottom;
    };
    assert.equal(await heading.evaluate(visibleInPreview), true);
    assert.equal(await first.evaluate(visibleInPreview), true);
    assert.equal(await longPreview.getByRole('button', { name: 'Delete breaker', exact: true })
      .evaluate(visibleInPreview), false);
  };
  await openLongPreview();
  await assertStartsAtPreview();
  await longPreview.evaluate(element => { element.scrollTop = element.scrollHeight; });
  assert.ok(await longPreview.evaluate(element => element.scrollTop) > 0);
  await tallPage.keyboard.press('Escape');
  await longPreview.waitFor({ state: 'hidden' });
  await openLongPreview();
  await assertStartsAtPreview();
  await longPreview.getByRole('button', { name: 'Cancel', exact: true }).click();
  await longPreview.waitFor({ state: 'hidden' });
  await button('Delete breaker: 2 · Study', tallPage).waitFor();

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
