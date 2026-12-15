import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { chromium } from 'playwright-core';

const legacy = { revision: 'legacy',
  breakers: [{ id: 'legacy-breaker', panelId: 'main', name: 'Study', position: '2', amps: null }],
  outlets: [{ id: 'legacy-point', floorId: 'ground', name: 'West wall', breakerId: 'legacy-breaker' }],
};

const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png' };

test('local directory persists, protects edits, and hands off records between isolated browsers', async t => {
  let phaseStarted = performance.now();
  const finishPhase = name => {
    const now = performance.now();
    console.log('Workspace pilot phase: ' + name + ' (' + ((now - phaseStarted) / 1000).toFixed(1) + 's)');
    phaseStarted = now;
  };
  // A build is immutable for this run. Serve the same bytes on each local
  // request without repeating disk reads for every module and reload.
  const builtPaths = (await readdir('dist', { withFileTypes: true }))
    .filter(entry => entry.isFile()).map(entry => '/' + entry.name);
  const assets = new Map();
  await Promise.all(builtPaths.map(async path => {
    const match = /^\/[a-z-]+\.(html|js|css|png)$/.exec(path);
    if (!match) return;
    const data = await readFile('dist' + path).catch(() => null);
    if (data) assets.set(path, { data, type: types[match[1]] });
  }));
  const server = createServer((req, res) => {
    if (req.url === '/fixture') return res.end('Fixture origin');
    const asset = assets.get(req.url === '/' ? '/index.html' : req.url);
    if (!asset) return res.writeHead(404).end();
    res.setHeader('Content-Type', asset.type);
    res.end(asset.data);
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  // Passive only: do not reroute requests or add service-worker, CORS or
  // connection blocks that could mask the behavior of the shipped app.
  const staticPaths = new Set(['/', '/fixture', ...builtPaths]);
  let staticRequests = 0;
  const unexpected = [];
  const observedContext = async options => {
    const observation = await browser.newContext(options);
    observation.on('request', request => {
      const target = new URL(request.url());
      const method = request.method();
      const noPayload = request.postData() === null;
      if (target.protocol === 'blob:' && target.origin === url && method === 'GET' && noPayload) return;
      if (target.origin === url && staticPaths.has(target.pathname) &&
          method === 'GET' && !target.search && noPayload) {
        staticRequests++;
      } else {
        // Never echo query strings, request bodies, or record names in logs.
        unexpected.push({ type: request.resourceType(), method, sameOrigin: target.origin === url,
          staticAsset: staticPaths.has(target.pathname), query: Boolean(target.search), payload: !noPayload });
      }
    });
    observation.on('page', tab => tab.on('websocket', () => unexpected.push({ type: 'websocket' })));
    return observation;
  };
  const context = await observedContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
  context.setDefaultTimeout(5_000);
  const page = await context.newPage();
  const button = (name, tab = page) => tab.getByRole('button', { name, exact: true });
  const submit = async () => {
    await button('Save').click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
  };
  const seedSnapshot = async (tab, snapshot, version = 1, image = null) => {
    await tab.goto(url + '/fixture');
    await tab.evaluate(({ data, version, image }) => new Promise((resolve, reject) => {
      if (image) data.floors[0].plan = { blob: new Blob([Uint8Array.from(image)], { type: 'image/png' }), width: 96, height: 60 };
      const request = indexedDB.open('breaker-guru', version);
      request.onupgradeneeded = () => request.result.createObjectStore('workspaces').put(data, 'sample');
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => reject(request.error);
    }), { data: snapshot, version, image });
    await tab.goto(url);
  };
  await seedSnapshot(page, legacy);
  const combobox = (name, tab = page) => tab.getByRole('combobox', { name, exact: true });
  const devices = page.getByRole('region', { name: 'Devices', exact: true });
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
  assert.deepEqual(upgraded, [6, 2, 'legacy']);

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
  await submit();
  const hallEntry = devices.locator('article').filter({ has: page.getByRole('heading', { name: 'Hall light', exact: true }) });
  await hallEntry.getByText('Unassigned', { exact: true }).waitFor();
  await button('Edit device: Hall light').click();
  await combobox('Breaker').selectOption({ label: '2 · Study' });
  await submit();
  await hallEntry.getByText('Inferred', { exact: true }).waitFor();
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
  assert.equal(await savedCount(), 1);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'device-detail');
  assert.equal(await page.getByRole('searchbox', { name: 'Search devices' }).inputValue(), 'study landing');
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

  finishPhase('directory entry and operations');
  // Transfer a real downloaded file to a clean context without a shared DB.
  await button('Edit device: Hall light').click();
  await combobox('Breaker').selectOption({ label: '2, 4 · Study' });
  await submit();
  await button('Edit device: Hall light').click();
  await combobox('Confidence').selectOption('verified');
  await page.getByLabel('Evidence note (optional)').fill('Fictional observation');
  await submit();
  const sourceIds = await devices.locator('article').evaluateAll(rows => rows.map(row => row.id));
  const downloadReady = page.waitForEvent('download');
  await button('Download directory backup').click();
  const download = await downloadReady;
  assert.equal(download.suggestedFilename(), 'breaker-guru-directory.json');
  const buffer = await readFile(await download.path());
  const targetContext = await observedContext({ viewport: { width: 360, height: 640 } });
  const target = await targetContext.newPage();
  target.setDefaultTimeout(5_000);
  await target.goto(url);
  await target.getByText('0 of 0 devices').waitFor();
  const pickFile = (tab, data = buffer) => tab.locator('#backup-file')
    .setInputFiles({ name: 'test-directory.json', mimeType: 'application/json', buffer: data });
  const targetPreview = target.getByRole('dialog', { name: 'Replace this directory?' });
  const targetButton = name => button(name, target);
  await pickFile(target);
  await targetPreview.getByText('Devices: 0 now → 3 after restore').waitFor();
  await target.keyboard.press('Escape');
  await targetPreview.waitFor({ state: 'hidden' });
  await target.reload();
  await target.getByText('0 of 0 devices').waitFor();
  await pickFile(target);
  await targetPreview.getByText('Floors: 1 now → 2 after restore').waitFor();
  await targetPreview.getByRole('button', { name: 'Replace directory' }).click();
  await targetPreview.waitFor({ state: 'hidden' });
  await target.reload();
  await targetButton('Hall light · Upstairs · Verified').waitFor();
  await targetButton('West wall · Ground floor · Inferred').waitFor();
  await target.getByText('Evidence: Fictional observation').waitFor();
  const targetDevices = target.getByRole('region', { name: 'Devices', exact: true }).locator('article');
  assert.deepEqual(await targetDevices.evaluateAll(rows => rows.map(row => row.id)), sourceIds);
  assert.equal(await targetDevices.getByText('Unassigned', { exact: true }).count(), 1);
  await pickFile(target, Buffer.from('{this is not valid'));
  await target.getByText(/Nothing was imported.*not valid backup JSON/).waitFor();
  await pickFile(target, Buffer.from(JSON.stringify({ ...JSON.parse(buffer), extra: ' '.repeat(1_048_577) })));
  await target.getByText(/Nothing was imported.*1 MB/).waitFor();
  await pickFile(target, Buffer.from(JSON.stringify({ ...JSON.parse(buffer), version: 2 })));
  await target.getByText(/Nothing was imported.*unsupported/).waitFor();

  await pickFile(target);
  await targetPreview.getByText('Devices: 3 now → 3 after restore').waitFor();
  const targetConcurrent = await targetContext.newPage();
  await targetConcurrent.goto(url);
  await button('Edit device: Lower outlet', targetConcurrent).click();
  await targetConcurrent.getByLabel('Name', { exact: true }).fill('Changed by another tab');
  await button('Save', targetConcurrent).click();
  await targetConcurrent.getByRole('dialog').waitFor({ state: 'hidden' });
  await targetPreview.getByRole('button', { name: 'Replace directory' }).click();
  await targetPreview.getByText(/Not restored.*another tab/).waitFor();
  assert.equal(await targetPreview.getByRole('button', { name: 'Replace directory' }).isDisabled(), true);
  await target.reload();
  await targetButton('Edit device: Changed by another tab').waitFor();

  await pickFile(target);
  await targetPreview.getByText('Devices: 3 now → 3 after restore').waitFor();
  await target.evaluate(() => {
    Object.defineProperty(window, 'indexedDB', { get() { throw new Error('Storage denied'); } });
  });
  await targetPreview.getByRole('button', { name: 'Replace directory' }).click();
  await targetPreview.getByText(/Not restored.*No changes were applied/).waitFor();
  await target.reload();
  await targetButton('Edit device: Changed by another tab').waitFor();

  // A delayed read must not cover an editor whose draft predates a restore.
  await target.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      return new Promise(resolve => { window.releaseBackupRead = resolve; }).then(() => {
        File.prototype.arrayBuffer = read;
        return read.call(this);
      });
    };
  });
  await pickFile(target);
  await target.getByText('Reading the backup file…').waitFor();
  await targetButton('Edit device: Changed by another tab').click();
  const draft = target.getByRole('dialog', { name: 'Edit device' });
  await draft.getByLabel('Name', { exact: true }).fill('Unsaved pre-restore draft');
  await target.evaluate(() => window.releaseBackupRead());
  await target.getByText(/Nothing was imported.*Finish or cancel the open editor/).waitFor();
  assert.equal(await targetPreview.isVisible(), false);
  assert.equal(await draft.getByLabel('Name', { exact: true }).inputValue(), 'Unsaved pre-restore draft');
  await draft.getByRole('button', { name: 'Cancel', exact: true }).click();
  await draft.waitFor({ state: 'hidden' });
  assert.equal(await targetButton('Choose backup file').isEnabled(), true);
  await pickFile(target);
  await targetPreview.getByText('Devices: 3 now → 3 after restore').waitFor();
  await targetPreview.getByRole('button', { name: 'Replace directory' }).click();
  await targetPreview.waitFor({ state: 'hidden' });
  assert.equal(await draft.isVisible(), false);
  await targetButton('Edit device: Lower outlet').waitFor();
  assert.equal(await targetButton('Edit device: Unsaved pre-restore draft').count(), 0);

  // Switch actions are independent of circuit wiring and persist as a
  // many-to-many record graph even across floors and refreshes.
  const addSwitch = async (name, level) => {
    await targetButton('Add device').click();
    await target.getByLabel('Name', { exact: true }).fill(name);
    await combobox('Floor', target).selectOption({ label: level });
    await combobox('Device type', target).selectOption('Switch');
    await targetButton('Save').click();
    await target.getByRole('dialog').waitFor({ state: 'hidden' });
  };
  await addSwitch('North switch', 'Ground floor');
  await addSwitch('South switch', 'Upstairs');
  await targetButton('View details: North switch').click();
  const northDetails = target.getByRole('region', { name: 'Device details: North switch' });
  await northDetails.getByText('Wiring role: Unknown', { exact: true }).waitFor();
  await targetButton('Manage switch controls').focus();
  await target.keyboard.press('Enter');
  const northControls = target.getByRole('dialog', { name: 'Switch controls: North switch' });
  await northControls.getByRole('combobox', { name: 'Wiring role (optional)' }).selectOption('3-way');
  assert.equal(await northControls.getByRole('combobox', { name: 'Control style (optional)' }).inputValue(), '');
  await northControls.getByRole('checkbox', { name: /Hall light · Light · Upstairs/ }).check();
  await northControls.getByRole('checkbox', { name: /West wall · Outlet · Ground floor/ }).check();
  assert.equal(await northControls.getByRole('checkbox', { name: /South switch/ }).count(), 0);
  await targetButton('Save switch controls').click();
  await northControls.waitFor({ state: 'hidden' });
  await northDetails.getByRole('button', { name: 'View controlled device: Hall light' }).waitFor();
  await northDetails.getByRole('button', { name: 'View controlled device: West wall' }).waitFor();
  await northDetails.getByText('Wiring role: 3-way').waitFor();
  await northDetails.getByText('Control style: Unknown').waitFor();
  await northDetails.getByText('Unassigned', { exact: true }).waitFor();

  await targetButton('View details: South switch').click();
  await targetButton('Manage switch controls').click();
  const southControls = target.getByRole('dialog', { name: 'Switch controls: South switch' });
  assert.equal(await southControls.getByRole('combobox', { name: 'Wiring role (optional)' }).inputValue(), '');
  await southControls.getByRole('combobox', { name: 'Control style (optional)' }).selectOption('Dimmer');
  await southControls.getByRole('checkbox', { name: /Hall light · Light · Upstairs/ }).check();
  await targetButton('Save switch controls').click();
  await southControls.waitFor({ state: 'hidden' });

  await target.reload();
  await targetButton('View details: Hall light').click();
  const hallDetails = target.getByRole('region', { name: 'Device details: Hall light' });
  await hallDetails.getByText('Verified', { exact: true }).waitFor();
  await hallDetails.getByText('Assignment evidence: Fictional observation').waitFor();
  await hallDetails.getByRole('button', { name: 'View controlling switch: North switch' }).waitFor();
  await hallDetails.getByRole('button', { name: 'View controlling switch: South switch' }).waitFor();
  await targetButton('Download partial directory backup').waitFor();
  await pickFile(target);
  await targetPreview.getByText(/Restore is blocked.*cannot replace/).waitFor();
  assert.equal(await targetPreview.getByRole('button', { name: 'Replace directory' }).isDisabled(), true);
  await target.keyboard.press('Escape');
  await targetPreview.waitFor({ state: 'hidden' });

  await hallDetails.getByRole('button', { name: 'View controlling switch: North switch' }).click();
  await northDetails.getByRole('button', { name: 'Delete selected switch' }).click();
  const deleteSwitch = target.getByRole('dialog', { name: 'Delete switch?' });
  await deleteSwitch.getByText('Hall light · Upstairs · Landing').waitFor();
  await deleteSwitch.getByText('West wall · Ground floor').waitFor();
  await target.keyboard.press('Escape');
  await deleteSwitch.waitFor({ state: 'hidden' });
  await northDetails.getByRole('button', { name: 'View controlled device: West wall' }).waitFor();
  await northDetails.getByRole('button', { name: 'Delete selected switch' }).click();
  await deleteSwitch.getByRole('button', { name: 'Delete switch', exact: true }).click();
  await deleteSwitch.waitFor({ state: 'hidden' });
  await target.reload();
  assert.equal(await targetButton('View details: North switch').count(), 0);
  await targetButton('View details: Hall light').click();
  await hallDetails.getByRole('button', { name: 'View controlling switch: South switch' }).waitFor();
  assert.equal(await hallDetails.getByRole('button', { name: 'View controlling switch: North switch' }).count(), 0);
  await hallDetails.getByText('Assignment evidence: Fictional observation').waitFor();
  await targetButton('View details: West wall').click();
  const westDetails = target.getByRole('region', { name: 'Device details: West wall' });
  await westDetails.getByText('Inferred', { exact: true }).waitFor();
  await westDetails.getByText('None recorded.').waitFor();

  // A future data column must not be silently erased by a directory restore.
  const extended = await (await observedContext()).newPage();
  extended.setDefaultTimeout(5_000);
  const records = JSON.parse(buffer).records;
  await seedSnapshot(extended, {
    schemaVersion: 2, revision: 'fixture-extra',
    ...records, planAssets: [{ id: 'fixture-plan', name: 'Omitted from directory export' }],
  }, 2);
  const partialReady = extended.waitForEvent('download');
  await button('Download partial directory backup', extended).click();
  const partial = await partialReady;
  assert.equal(partial.suggestedFilename(), 'breaker-guru-directory-partial.json');
  const partialJson = JSON.parse(await readFile(await partial.path(), 'utf8'));
  assert.equal(partialJson.partial, true);
  assert.equal(Object.hasOwn(partialJson.records, 'planAssets'), false);
  await pickFile(extended, Buffer.from(JSON.stringify(partialJson)));
  const blocked = extended.getByRole('dialog', { name: 'Replace this directory?' });
  await blocked.getByText(/Restore is blocked.*cannot replace/).waitFor();
  await blocked.getByText(/This is a partial backup/).waitFor();
  assert.equal(await blocked.getByRole('button', { name: 'Replace directory' }).isDisabled(), true);

  finishPhase('directory backups and switch controls');
  // Generate two abstract test images locally. JPEG also carries a synthetic
  // EXIF orientation so the saved image must turn pixels and discard metadata.
  const encodedImage = async (mime, width, height) => Buffer.from(await page.evaluate(
    async ({ mime, width, height }) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#144667';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#65e5f0';
      ctx.fillRect(4, 4, width / 3, height / 3);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, mime, 0.94));
      return [...new Uint8Array(await blob.arrayBuffer())];
    }, { mime, width, height },
  ));
  const png = await encodedImage('image/png', 96, 60);
  const jpeg = await encodedImage('image/jpeg', 80, 48);
  const exif = Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000600000000000000', 'hex');
  const rotated = Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]);
  const chooseImage = (buffer, name = 'fictional.png') => page.locator('#plan-file')
    .setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  const viewPlan = page.locator('#plan-preview');
  const shownPlan = page.getByRole('img', { name: 'Floor plan for Ground floor' });

  await page.getByText(/No floor-plan image/).waitFor();
  await chooseImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'));
  await page.getByText(/Not saved.*SVG and PDF are not supported/).waitFor();
  await chooseImage(Buffer.alloc(8 * 1024 * 1024 + 1));
  await page.getByText(/Not saved.*8 MiB/).waitFor();
  const declaredLarge = Buffer.from(png);
  declaredLarge.writeUInt32BE(4096, 16);
  declaredLarge.writeUInt32BE(4096, 20);
  await chooseImage(declaredLarge);
  await page.getByText(/Not saved.*8 megapixels/).waitFor();
  await chooseImage(png.subarray(0, 33));
  await page.getByText(/Not saved.*Could not decode/).waitFor();

  await page.evaluate(() => {
    window.revokedPlans = [];
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = url => { window.revokedPlans.push(url); revoke(url); };
  });
  await chooseImage(png);
  await viewPlan.getByRole('heading', { name: 'Add floor plan: Ground floor' }).waitFor();
  const draftImage = viewPlan.getByRole('img', { name: 'Candidate floor-plan image' });
  assert.equal(await draftImage.evaluate(async img => { await img.decode(); return img.naturalWidth; }), 96);
  const previewUrl = await draftImage.getAttribute('src');
  await viewPlan.getByRole('button', { name: 'Save floor plan' }).click();
  await viewPlan.waitFor({ state: 'hidden' });
  await page.waitForFunction(url => window.revokedPlans.includes(url), previewUrl);
  const firstSavedURL = await shownPlan.getAttribute('src');
  await combobox('View floor plan').selectOption({ label: 'Upstairs' });
  await page.getByText(/No floor-plan image/).waitFor();
  assert.equal(await page.evaluate(url => window.revokedPlans.includes(url), firstSavedURL), true);
  await combobox('View floor plan').selectOption({ label: 'Ground floor' });

  await chooseImage(rotated, 'fixture.jpg');
  await viewPlan.getByRole('heading', { name: 'Replace floor plan: Ground floor' }).waitFor();
  await viewPlan.getByText('Current · 96 × 60 px').waitFor();
  await viewPlan.getByText('New · 48 × 80 px').waitFor();
  const replacePlan = viewPlan.getByRole('button', { name: 'Replace floor plan' });
  assert.equal(await replacePlan.isDisabled(), true);
  await page.keyboard.press('Escape');
  await viewPlan.waitFor({ state: 'hidden' });
  assert.equal(await shownPlan.evaluate(img => img.naturalWidth), 96);

  await chooseImage(rotated, 'fixture.jpg');
  await viewPlan.getByRole('radio', { name: /Keep placements/ }).check();
  await stale.reload();
  await button('Edit breaker: 2, 4 · Study', stale).click();
  await stale.getByLabel('Existing panel label (optional)').fill('Persisted while preview was open');
  await button('Save', stale).click();
  await stale.getByRole('dialog').waitFor({ state: 'hidden' });
  await replacePlan.click();
  await viewPlan.getByText(/Not saved.*changed in another tab/).waitFor();
  assert.equal(await replacePlan.isDisabled(), true);
  await page.reload();
  assert.equal(await shownPlan.evaluate(async img => { await img.decode(); return img.naturalWidth; }), 96);

  await chooseImage(rotated, 'fixture.jpg');
  await viewPlan.getByRole('radio', { name: /Clear placements/ }).check();
  await page.evaluate(() => {
    Object.defineProperty(window, 'indexedDB', { get() { throw new Error('Storage denied'); } });
  });
  await replacePlan.click();
  await viewPlan.getByText(/Not saved.*current floor plan and directory are unchanged/).waitFor();
  await page.reload();
  assert.equal(await shownPlan.evaluate(async img => { await img.decode(); return img.naturalWidth; }), 96);

  await chooseImage(rotated, 'fixture.jpg');
  await viewPlan.getByRole('radio', { name: /Keep placements/ }).check();
  await replacePlan.click();
  await viewPlan.waitFor({ state: 'hidden' });
  await page.reload();
  assert.deepEqual(await shownPlan.evaluate(async img => { await img.decode(); return [img.naturalWidth, img.naturalHeight]; }), [48, 80]);
  const stored = await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('breaker-guru');
    request.onsuccess = () => {
      const db = request.result;
      const get = db.transaction('workspaces').objectStore('workspaces').get('sample');
      get.onsuccess = async () => {
        db.close();
        const blob = get.result.floors.find(floor => floor.id === 'ground').plan.blob;
        resolve({ bytes: [...new Uint8Array(await blob.arrayBuffer())], type: blob.type });
      };
      get.onerror = () => reject(get.error);
    };
    request.onerror = () => reject(request.error);
  }));
  assert.equal(stored.type, 'image/jpeg');
  assert.equal(Buffer.from(stored.bytes).includes(Buffer.from('Exif\u0000\u0000')), false);
  assert.deepEqual(await devices.locator('article').evaluateAll(rows => rows.map(row => row.id)), sourceIds);
  await button('Download partial directory backup').waitFor();
  await pickFile(page);
  const planRestore = page.getByRole('dialog', { name: 'Replace this directory?' });
  await planRestore.getByText(/Restore is blocked.*cannot replace/).waitFor();
  assert.equal(await planRestore.getByRole('button', { name: 'Replace directory' }).isDisabled(), true);
  await page.keyboard.press('Escape');
  await planRestore.waitFor({ state: 'hidden' });

  const map = page.getByRole('region', { name: 'Scrollable floor-plan map' });
  const mapDevices = page.getByRole('region', { name: 'Devices on this floor' });
  await mapDevices.getByRole('heading', { name: 'Not on plan' }).waitFor();
  await button('Add device on this floor').click();
  assert.equal(await page.getByRole('dialog').getByRole('combobox', { name: 'Floor' })
    .evaluate(select => select.selectedOptions[0].textContent), 'Ground floor');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  await button('Place pin: West wall').focus();
  await page.keyboard.press('Enter');
  const xField = page.getByRole('spinbutton', { name: 'From left (%)' });
  const yField = page.getByRole('spinbutton', { name: 'From top (%)' });
  assert.equal(await xField.evaluate(field => document.activeElement === field), true);
  await xField.fill('30');
  await yField.fill('24');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  const westPin = button('West wall pin · Outlet · Inferred');
  await westPin.waitFor();
  assert.equal(await button('Move pin: West wall').evaluate(el => document.activeElement === el), true);
  await westPin.tap();
  await page.getByText('Selected: West wall · Outlet · Inferred · Placed').waitFor();
  assert.equal(await westPin.getAttribute('aria-pressed'), 'true');

  const actualPlacement = () => westPin.evaluate(pin => {
    const marker = pin.getBoundingClientRect();
    const img = document.querySelector('#saved-plan').getBoundingClientRect();
    return [
      Math.round((marker.left + marker.width / 2 - img.left) / img.width * 100),
      Math.round((marker.top + marker.height / 2 - img.top) / img.height * 100),
    ];
  });
  assert.deepEqual(await actualPlacement(), [30, 24]);
  // Switch from a blank floor, but withhold the next image URL to prove
  // that layout and pin coordinates do not depend on the browser decoding it.
  await combobox('View floor plan').selectOption({ label: 'Upstairs' });
  await page.getByText(/No floor-plan image/).waitFor();
  await page.evaluate(() => {
    const source = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      ...source,
      set(value) {
        if (this.id !== 'saved-plan') return source.set.call(this, value);
        window.releasePlanImage = () => {
          Object.defineProperty(HTMLImageElement.prototype, 'src', source);
          source.set.call(this, value);
        };
      },
    });
  });
  await combobox('View floor plan').selectOption({ label: 'Ground floor' });
  await westPin.waitFor();
  assert.equal(await shownPlan.evaluate(img => img.naturalWidth), 0);
  const reserved = await shownPlan.evaluate(img => img.getBoundingClientRect().height);
  assert.ok(reserved > 0);
  assert.deepEqual(await actualPlacement(), [30, 24]);
  await button('Move pin: West wall').focus();
  await page.keyboard.press('Enter');
  assert.equal(await xField.evaluate(el => document.activeElement === el), true);
  await shownPlan.tap({ position: { x: 18, y: 22 } });
  assert.equal(await xField.inputValue(), '30');
  assert.equal(await yField.inputValue(), '24');
  await button('Cancel pin edit').click();
  await page.evaluate(() => window.releasePlanImage());
  await shownPlan.evaluate(img => img.decode());
  assert.equal(await shownPlan.evaluate(img => img.getBoundingClientRect().height), reserved);
  assert.deepEqual(await actualPlacement(), [30, 24]);
  await button('Zoom in').tap();
  await page.getByText('150%', { exact: true }).waitFor();
  await map.evaluate(el => { el.scrollLeft = 0; });
  await map.focus();
  assert.equal(await map.evaluate(element => document.activeElement === element), true);
  assert.ok(await map.evaluate(element => element.scrollWidth > element.clientWidth));
  await page.keyboard.press('ArrowRight');
  assert.ok(await map.evaluate(element => element.scrollLeft > 0));
  await page.keyboard.press('ArrowLeft');
  assert.equal(await map.evaluate(element => element.scrollLeft), 0);
  assert.deepEqual(await actualPlacement(), [30, 24]);
  await page.setViewportSize({ width: 520, height: 740 });
  assert.deepEqual(await actualPlacement(), [30, 24]);
  await page.setViewportSize({ width: 360, height: 740 });

  await button('Reset view').tap();
  const planSize = await shownPlan.evaluate(img => ({ x: img.clientWidth * 0.72, y: img.clientHeight * 0.18 }));
  await shownPlan.tap({ position: planSize });
  assert.deepEqual(await actualPlacement(), [30, 24]);
  await button('Move pin: West wall').tap();
  await map.scrollIntoViewIfNeeded();
  const drag = await map.evaluate(element => {
    const viewport = element.getBoundingClientRect();
    const image = element.querySelector('img').getBoundingClientRect();
    return {
      x: Math.max(image.left, viewport.left, 0) + 30,
      y: Math.max(image.top, viewport.top, 0) + 35,
    };
  });
  await page.mouse.move(drag.x, drag.y);
  await page.mouse.down();
  await page.mouse.move(drag.x + 44, drag.y + 24, { steps: 6 });
  await page.mouse.up();
  assert.equal(await xField.inputValue(), '30');
  assert.equal(await yField.inputValue(), '24');
  await shownPlan.tap({ position: planSize });
  assert.ok(Math.abs(Number(await xField.inputValue()) - 72) < 2);
  assert.ok(Math.abs(Number(await yField.inputValue()) - 18) < 2);
  assert.deepEqual(await actualPlacement(), [30, 24]);
  await button('Cancel pin edit').tap();

  await page.reload();
  await westPin.waitFor();
  assert.deepEqual(await actualPlacement(), [30, 24]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await combobox('View floor plan').selectOption({ label: 'Upstairs' });
  await chooseImage(png);
  await viewPlan.getByRole('heading', { name: 'Add floor plan: Upstairs' }).waitFor();
  await viewPlan.getByRole('button', { name: 'Save floor plan' }).click();
  await viewPlan.waitFor({ state: 'hidden' });
  await button('Place pin: Hall light').click();
  await xField.fill('44');
  await yField.fill('38');
  await button('Save pin location').click();
  const hallPin = button('Hall light pin · Light · Verified');
  await hallPin.waitFor();

  await button('Edit device: Lower outlet').click();
  await combobox('Breaker').selectOption({ label: '2, 4 · Study' });
  await submit();
  // The optional panel layout reuses directory/circuit selection on narrow touch screens.
  const layout = page.getByRole('region', { name: 'Panel layout', exact: true });
  const layoutToggle = page.locator('#panel-layout-toggle');
  assert.equal(await layout.isVisible(), false);
  assert.equal(await layoutToggle.getAttribute('aria-expanded'), 'false');
  await layoutToggle.focus();
  await page.keyboard.press('Enter');
  assert.equal(await layoutToggle.getAttribute('aria-expanded'), 'true');
  const table = layout.getByRole('table', { name: 'Recorded panel layout' });
  assert.deepEqual(await table.getByRole('columnheader').allTextContents(), ['Odd positions (left)', 'Even positions (right)']);
  await table.getByText('Slot 1 · No record', { exact: true }).waitFor();
  const slot2 = table.getByRole('button', { name: /^Slot 2/ });
  const slot4 = table.getByRole('button', { name: /^Slot 4/ });
  await slot2.getByText('Study', { exact: true }).waitFor();
  await slot2.getByText('15 A', { exact: true }).waitFor();
  assert.equal(await table.getByText(/From entered label:|Panel label:/).count(), 0);
  await page.locator('#breakers').getByText('Panel label: Persisted while preview was open', { exact: true }).waitFor();
  await slot2.focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'record-legacy-breaker');
  assert.equal(await slot2.getAttribute('aria-pressed'), 'true');
  assert.equal(await slot4.getAttribute('aria-pressed'), 'true');
  await button('Hall light · Upstairs · Verified').click();
  await page.getByRole('region', { name: 'Device details: Hall light' }).waitFor();
  assert.equal(await slot2.getAttribute('aria-pressed'), 'true');
  await slot4.tap();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'record-legacy-breaker');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await layoutToggle.click();
  assert.equal(await layout.isVisible(), false);
  assert.equal(await button('Select circuit: 2, 4 · Study').getAttribute('aria-pressed'), 'true');
  await page.getByRole('link', { name: 'Map', exact: true }).click();
  await page.getByText('Selected circuit: 2, 4 · Study · 3 linked devices').waitFor();
  await page.getByText(/Ground floor · 1 placed · 1 unplaced/).waitFor();
  await page.getByText(/Upstairs \(current floor\) · 1 placed · 0 unplaced/).waitFor();
  assert.equal(await hallPin.getAttribute('aria-description'), 'On selected circuit');
  await button('View floor: Ground floor').click();
  await westPin.waitFor();
  await page.getByText('Selected circuit: 1 unplaced on this floor.').waitFor();
  assert.equal(await button('Show on map: Lower outlet').count(), 0);

  const search = page.getByRole('searchbox', { name: 'Search devices' });
  await search.fill('Hall light');
  await page.getByText(/No placed devices on the selected circuit match the current filters/).waitFor();
  assert.equal(await westPin.count(), 0);
  await button('View floor: Upstairs').click();
  await hallPin.waitFor();
  await button('Show on map: Hall light').click();
  assert.equal(await hallPin.evaluate(el => document.activeElement === el), true);
  assert.equal(await search.inputValue(), 'Hall light');
  await button('Device details: Hall light').click();
  await page.getByRole('region', { name: 'Device details: Hall light' }).waitFor();
  await button('West wall · Ground floor · Inferred').click();
  const detail = page.getByRole('region', { name: 'Device details: West wall' });
  await detail.waitFor();
  assert.equal(await savedCount(), 1);
  await detail.getByRole('button', { name: 'Show selected device on map' }).click();
  await westPin.waitFor();
  await page.getByText(/is visible for context even though it does not match the filters/).waitFor();
  assert.equal(await search.inputValue(), 'Hall light');

  await westPin.focus();
  await page.keyboard.press('Enter');
  await westPin.waitFor();
  assert.equal(await westPin.evaluate(el => document.activeElement === el), true);
  assert.equal(await westPin.getAttribute('aria-pressed'), 'true');
  await westPin.tap();
  assert.equal(await westPin.evaluate(el => document.activeElement === el), true);
  assert.equal(await search.inputValue(), 'Hall light');
  await page.getByText(/visible for context even though it does not match the filters/).waitFor();
  await button('Move pin: West wall').click();
  assert.equal(await xField.evaluate(input => document.activeElement === input), true);
  await westPin.waitFor();
  await button('Cancel pin edit').click();
  await westPin.waitFor();
  assert.equal(await search.inputValue(), 'Hall light');

  await detail.getByRole('button', { name: 'Edit selected device' }).click();
  await combobox('Breaker').selectOption({ label: 'Unassigned' });
  await submit();
  await page.getByText('This device is unassigned. No circuit selected.').waitFor();
  await button('Select circuit: 2, 4 · Study').click();
  await page.getByText('Selected circuit: 2, 4 · Study · 2 linked devices').waitFor();
  await button('Clear map selection').click();
  await page.getByText('No circuit selected.', { exact: true }).waitFor();
  assert.equal(await search.inputValue(), 'Hall light');
  await search.fill('');
  await button('Edit device: West wall').click();
  await combobox('Breaker').selectOption({ label: '2, 4 · Study' });
  await submit();
  await westPin.waitFor();

  await chooseImage(png);
  await viewPlan.getByRole('radio', { name: /Keep placements/ }).check();
  await replacePlan.click();
  await viewPlan.waitFor({ state: 'hidden' });
  await westPin.waitFor();
  assert.deepEqual(await actualPlacement(), [30, 24]);
  await page.reload();
  await westPin.waitFor();
  assert.deepEqual(await actualPlacement(), [30, 24]);
  await chooseImage(rotated, 'fixture.jpg');
  await viewPlan.getByRole('radio', { name: /Clear placements/ }).check();
  await replacePlan.click();
  await viewPlan.waitFor({ state: 'hidden' });
  await page.reload();
  await button('Place pin: West wall').waitFor();
  assert.equal(await westPin.count(), 0);
  assert.deepEqual(await devices.locator('article').evaluateAll(rows => rows.map(row => row.id)), sourceIds);
  await button('Download partial directory backup').waitFor();

  await button('Place pin: West wall').click();
  await xField.fill('37');
  await yField.fill('58');
  await button('Save pin location').click();
  await westPin.waitFor();
  await button('Add device').click();
  await page.getByLabel('Name', { exact: true }).fill('Workspace switch');
  await combobox('Device type').selectOption('Switch');
  await submit();
  await button('View details: Workspace switch').click();
  await button('Manage switch controls').click();
  const workspaceSwitch = page.getByRole('dialog', { name: 'Switch controls: Workspace switch' });
  await workspaceSwitch.getByRole('combobox', { name: 'Wiring role (optional)' }).selectOption('3-way');
  await workspaceSwitch.getByRole('combobox', { name: 'Control style (optional)' }).selectOption('Dimmer');
  await workspaceSwitch.getByRole('checkbox', { name: /Hall light · Light/ }).check();
  await workspaceSwitch.getByRole('checkbox', { name: /West wall · Outlet/ }).check();
  await button('Save switch controls').click();
  await workspaceSwitch.waitFor({ state: 'hidden' });

  // Author an empty observation and a linked footprint in the touch-width UI.
  // A suggested label may move to the fallback, but an explicit claim blocks save.
  const panelEditTrigger = button('Edit panel positions');
  const panelEdit = page.getByRole('dialog', { name: 'Edit panel positions', exact: true });
  const panelSave = panelEdit.getByRole('button', { name: 'Save panel positions' });
  const panelChange = panelEdit.getByRole('combobox', { name: 'Change', exact: true });
  const panelPlacement = panelEdit.getByRole('combobox', { name: 'Recorded placement' });
  const panelSlot = panelEdit.getByRole('spinbutton', { name: 'Starting slot' });
  await panelEditTrigger.tap();
  await panelChange.selectOption('mark');
  await panelEdit.getByRole('spinbutton', { name: 'Slot number' }).fill('2');
  await panelEdit.getByText(/Overlapping labels will remain available below the layout.*Study/).waitFor();
  await panelSave.tap();
  await panelEdit.waitFor({ state: 'hidden' });
  await panelEditTrigger.focus();
  await page.keyboard.press('Enter');
  await panelEdit.getByRole('combobox', { name: 'Breaker', exact: true }).selectOption({ label: '2, 4 · Study' });
  assert.equal(await panelPlacement.inputValue(), 'none');
  assert.equal(await panelSlot.isVisible(), false);
  await panelPlacement.selectOption('pair');
  await panelSlot.fill('2');
  await panelEdit.getByText('Slot 2 is marked empty. Clear the empty mark first.', { exact: true }).waitFor();
  assert.equal(await panelSave.isDisabled(), true);
  await panelSlot.fill('1');
  await panelEdit.getByText('Record linked slots 1 and 3 for 2, 4 · Study.', { exact: true }).waitFor();
  await panelSave.tap();
  await panelEdit.waitFor({ state: 'hidden' });

  await button('Add floor').click();
  await page.getByLabel('Name', { exact: true }).fill('Sketch fixture floor');
  await submit();
  await combobox('View floor plan').selectOption({ label: 'Sketch fixture floor' });
  await button('Start blank room sketch').tap();
  await button('Remove empty room sketch').waitFor();
  assert.equal(await button('Choose floor-plan image').isVisible(), false);
  await button('Add device on this floor').click();
  await page.getByLabel('Name', { exact: true }).fill('Sketch fixture outlet');
  await combobox('Breaker').selectOption({ label: '2, 4 · Study' });
  await submit();
  await button('Place pin: Sketch fixture outlet').click();
  const savedSketch = page.locator('#saved-sketch');
  const sketchSize = await savedSketch.boundingBox();
  await savedSketch.tap({ position: { x: sketchSize.width * 0.45, y: sketchSize.height * 0.72 } });
  assert.ok(Math.abs(Number(await xField.inputValue()) - 45) < 2);
  assert.ok(Math.abs(Number(await yField.inputValue()) - 72) < 2);
  await xField.fill('45');
  await yField.fill('72');
  await button('Save pin location').click();
  await button('Sketch fixture outlet pin · Outlet · Inferred').waitFor();

  const sketchMap = page.getByRole('region', { name: 'Room sketch map' });
  await sketchMap.evaluate(map => map.scrollIntoView({ block: 'center' }));
  const beforeSwipe = await page.evaluate(() => scrollY);
  const swipeArea = await savedSketch.boundingBox();
  const swipeStart = { x: Math.round(swipeArea.x + swipeArea.width / 3), y: Math.round(swipeArea.y + swipeArea.height * 0.8) };
  const pageTouch = await context.newCDPSession(page);
  await pageTouch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [swipeStart] });
  for (const dy of [25, 55, 95]) {
    await pageTouch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: swipeStart.x, y: swipeStart.y - dy }] });
  }
  await pageTouch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await pageTouch.detach();
  await page.waitForFunction(previous => scrollY > previous, beforeSwipe);
  assert.equal(await sketchMap.evaluate(map => map.scrollTop), 0);
  assert.equal(await button('Remove empty room sketch').isVisible(), false);
  const roomEditor = page.getByRole('dialog', { name: 'Edit room sketch: Sketch fixture floor' });
  const roomSave = roomEditor.getByRole('button', { name: 'Save rectangle' });
  await button('Edit room sketch').tap();
  await roomEditor.getByRole('textbox', { name: 'Room name' }).fill('Fixture workshop');
  const sketchPreview = roomEditor.locator('#room-sketch-preview');
  await sketchPreview.tap({ position: { x: 150, y: 90 } });
  assert.notEqual(await roomEditor.getByRole('spinbutton', { name: 'Left', exact: true }).inputValue(), '100');
  await roomSave.tap();
  await roomEditor.waitFor({ state: 'hidden' });
  await button('Edit rectangle: Fixture workshop').focus();
  await page.keyboard.press('Enter');
  await roomEditor.getByRole('spinbutton', { name: 'Left', exact: true }).fill('310');
  await roomEditor.getByRole('spinbutton', { name: 'Top', exact: true }).fill('130');
  await roomEditor.getByRole('spinbutton', { name: 'Width', exact: true }).fill('375');
  const drawing = async () => Promise.all(['Left', 'Top', 'Width', 'Height'].map(async name =>
    Number(await roomEditor.getByRole('spinbutton', { name, exact: true }).inputValue())));
  const lowerRight = roomEditor.locator('[data-room-corner="bottom-right"]');
  assert.equal(await roomEditor.locator('[data-room-corner]:visible').count(), 4);
  await sketchPreview.evaluate(preview => preview.scrollIntoView({ block: 'center' }));
  const board = await sketchPreview.boundingBox();
  const initialTarget = await lowerRight.boundingBox();
  assert.deepEqual([initialTarget.width, initialTarget.height], [44, 44]);
  await page.mouse.move(initialTarget.x + 22, initialTarget.y + 22);
  await page.mouse.down();
  // Releasing beyond the canvas clamps to its edge, not a new position.
  await page.mouse.move(board.x + board.width + 28, board.y + board.height + 28, { steps: 3 });
  await page.mouse.up();
  const dragged = [310, 130, 690, 620];
  assert.deepEqual(await drawing(), dragged);

  const cornerPoint = async () => {
    const target = await lowerRight.boundingBox();
    return { x: target.x + 18, y: target.y + 18 };
  };
  const escapePoint = await cornerPoint();
  await page.mouse.move(escapePoint.x, escapePoint.y);
  await page.mouse.down();
  await page.mouse.move(escapePoint.x - 30, escapePoint.y - 25);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.deepEqual(await drawing(), dragged, 'Escape cancels the gesture without closing the draft.');

  const touch = await context.newCDPSession(page);
  const sendTouch = (type, point) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
  const contact = await cornerPoint();
  await sendTouch('touchStart', contact);
  await sendTouch('touchMove', { x: contact.x - 30, y: contact.y - 25 });
  assert.ok((await drawing())[2] < dragged[2], 'A touch drag updates the draft.');
  await sendTouch('touchCancel');
  assert.deepEqual(await drawing(), dragged, 'Pointer cancellation restores the previous draft.');

  // CSS alone stops Chrome scroll, so also witness that the real native touch
  // events are canceled. That is the fallback for the reported iOS behavior.
  await roomEditor.evaluate(dialog => {
    dialog.dataset.cancelledCornerTouches = '';
    for (const type of ['touchstart', 'touchmove']) dialog.addEventListener(type, event => {
      if (event.isTrusted && event.defaultPrevented && event.target.closest('[data-room-corner]')) {
        dialog.dataset.cancelledCornerTouches += type + ' ';
      }
    }, { once: true, passive: true });
  });
  const scrollOffsets = () => roomEditor.evaluate(dialog => [window.scrollY, dialog.scrollTop]);
  const beforeCornerScroll = await scrollOffsets();
  const vertical = await cornerPoint();
  await sendTouch('touchStart', vertical);
  for (const dy of [15, 30, 45]) await sendTouch('touchMove', { x: vertical.x, y: vertical.y - dy });
  await sendTouch('touchEnd');
  assert.equal(await roomEditor.getAttribute('data-cancelled-corner-touches'), 'touchstart touchmove ');
  const savedHeight = Math.round(dragged[3] - 45 * 750 / board.height);
  assert.deepEqual(await drawing(), [310, 130, 690, savedHeight], 'Vertical resize commits to the draft, with its opposite corner fixed.');
  assert.deepEqual(await scrollOffsets(), beforeCornerScroll, 'Neither page nor dialog scrolls while resizing.');

  const outside = { x: board.x + 10, y: board.y + 80 };
  assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, outside), 'room-sketch-preview');
  await sendTouch('touchStart', outside);
  for (const dy of [15, 30, 60]) await sendTouch('touchMove', { x: outside.x, y: outside.y + dy });
  await sendTouch('touchEnd');
  await touch.detach();
  await page.waitForFunction(previous => document.getElementById('room-sketch-editor').scrollTop < previous, beforeCornerScroll[1]);
  assert.deepEqual(await drawing(), [310, 130, 690, savedHeight], 'An ordinary swipe still scrolls without changing the draft.');
  await roomSave.click();
  await roomEditor.waitFor({ state: 'hidden' });

  // Author both panel settings without losing existing physical observations.
  await button('Configure main panel').tap();
  const panelSettings = page.getByRole('dialog', { name: 'Configure main panel' });
  const panelSlots = panelSettings.getByRole('spinbutton', { name: 'Number of slots (optional)' });
  const panelSettingsSave = panelSettings.getByRole('button', { name: 'Save panel settings' });
  await panelSettings.getByRole('combobox', { name: 'Panel room' }).selectOption({ label: 'Landing · Upstairs' });
  await panelSlots.fill('2');
  await panelSettings.getByText(/Move or clear recorded breaker positions and empty marks.*slots 3/).waitFor();
  assert.equal(await panelSettingsSave.isDisabled(), true);
  await panelSlots.fill('5');
  await panelSettingsSave.tap();
  await panelSettings.waitFor({ state: 'hidden' });
  await page.reload();
  await page.getByText('Panel room: Landing · Upstairs · 5 configured slots', { exact: true }).waitFor();

  const workspaceDownloadReady = page.waitForEvent('download');
  await button('Download full workspace backup').click();
  const workspaceDownload = await workspaceDownloadReady;
  assert.equal(workspaceDownload.suggestedFilename(), 'breaker-guru-workspace.json');
  const workspaceFile = await readFile(await workspaceDownload.path());
  const workspaceWire = JSON.parse(workspaceFile);
  assert.equal(workspaceWire.format, 'breaker-guru-workspace');
  assert.deepEqual(workspaceWire.records.recordedEmptySlots, [2]);
  assert.deepEqual(workspaceWire.records.breakers[0].physicalSlots, [1, 3]);
  assert.deepEqual(workspaceWire.records.breakers[0].positions, ['2', '4']);
  assert.equal(workspaceWire.version, 4);
  assert.deepEqual(workspaceWire.records.panelSettings, {
    roomId: workspaceWire.records.rooms.find(room => room.name === 'Landing').id, slotCount: 5,
  });
  assert.deepEqual(workspaceWire.records.floors.filter(floor => floor.plan).map(f => [f.plan.width, f.plan.height]), [[48, 80], [96, 60]]);
  const exportedSketch = workspaceWire.records.floors.find(f => f.name === 'Sketch fixture floor');
  const exportedRoom = workspaceWire.records.rooms.find(room => room.name === 'Fixture workshop');
  assert.equal(exportedRoom.floorId, exportedSketch.id);
  assert.deepEqual(exportedSketch.sketch,
    { width: 1000, height: 750, rooms: [{ roomId: exportedRoom.id, x: 310, y: 130, width: 690, height: savedHeight }] });
  assert.deepEqual(workspaceWire.records.points.find(point => point.name === 'Sketch fixture outlet').placement, { x: 0.45, y: 0.72 });
  const workspaceIds = workspaceWire.records.points.map(point => 'record-' + point.id).sort();

  finishPhase('images, pins, and panel editor');
  // Two independent profiles never share storage. A separate empty tab
  // is left holding a draft to also verify that deletion is not an ABA reset.
  const fullContext = await observedContext({ viewport: { width: 1280, height: 800 } });
  const fullTarget = await fullContext.newPage();
  const emptyTab = await fullContext.newPage();
  fullTarget.setDefaultTimeout(5_000);
  emptyTab.setDefaultTimeout(5_000);
  await emptyTab.goto(url);
  await button('Add device', emptyTab).click();
  await emptyTab.getByLabel('Name', { exact: true }).fill('Pre-delete empty draft');
  await fullTarget.goto(url);
  await fullTarget.getByText('0 of 0 devices').waitFor();
  const fullDialog = fullTarget.getByRole('dialog', { name: 'Replace this workspace?' });
  const replaceFull = fullDialog.getByRole('button', { name: 'Replace workspace' });
  const currentControls = fullTarget.getByRole('region', { name: 'Device details: Workspace switch' });
  const groundPlan = fullTarget.getByRole('img', { name: 'Floor plan for Ground floor' });
  const dimensions = image => image.evaluate(async img => {
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  });
  const chooseWorkspaceFile = async () => {
    // Use the real chooser: it stays disabled until a previous dialog's
    // queued close handler has cleared its pending state.
    const [chooser] = await Promise.all([
      fullTarget.waitForEvent('filechooser', { timeout: 5_000 }),
      button('Choose backup file', fullTarget).click(),
    ]);
    await chooser.setFiles({ name: workspaceDownload.suggestedFilename(), mimeType: 'application/json', buffer: workspaceFile });
  };
  await chooseWorkspaceFile();
  await fullDialog.getByText('Floor plans: 0 now → 2 after restore').waitFor();
  await fullDialog.getByText('Placed pins: 0 now → 3 after restore').waitFor();
  await fullDialog.getByText('Room sketches: 0 now → 1 after restore').waitFor();
  await fullDialog.getByText('Sketched room rectangles: 0 now → 1 after restore').waitFor();
  await fullDialog.getByText('Switch records with settings or links: 0 now → 1 after restore').waitFor();
  await fullDialog.getByText('Recorded breaker slots: 0 now → 2 after restore').waitFor();
  await fullDialog.getByText('Configured panel slots: Not configured now → 5 after restore').waitFor();
  await fullDialog.getByText('Slots recorded empty: 0 now → 1 after restore').waitFor();
  await fullTarget.keyboard.press('Escape');
  await fullDialog.waitFor({ state: 'hidden' });
  await fullTarget.getByText('0 of 0 devices').waitFor();
  await chooseWorkspaceFile();
  await fullDialog.getByText('Floor plans: 0 now → 2 after restore').waitFor();
  await replaceFull.click();
  const restoredWorkspace = fullTarget.getByText('Workspace restored in this browser.', { exact: true });
  const restoreError = fullDialog.locator('#restore-error:not(:empty)');
  await restoredWorkspace.or(restoreError).waitFor();
  assert.equal(await fullTarget.locator('#restore-error').textContent(), '');
  await fullDialog.waitFor({ state: 'hidden' });
  await fullTarget.reload();
  await button('West wall pin · Outlet · Inferred', fullTarget).waitFor();
  assert.deepEqual(await dimensions(groundPlan), [48, 80]);
  await combobox('View floor plan', fullTarget).selectOption({ label: 'Upstairs' });
  await button('Hall light pin · Light · Verified', fullTarget).waitFor();
  assert.deepEqual(await dimensions(fullTarget.getByRole('img', { name: 'Floor plan for Upstairs' })), [96, 60]);
  const importedIds = await fullTarget.getByRole('region', { name: 'Devices', exact: true })
    .locator('article').evaluateAll(rows => rows.map(row => row.id).sort());
  assert.deepEqual(importedIds, workspaceIds);
  await button('View details: Workspace switch', fullTarget).click();
  await currentControls.getByText('Wiring role: 3-way').waitFor();
  await currentControls.getByText('Control style: Dimmer').waitFor();
  await currentControls.getByText('Unassigned', { exact: true }).waitFor();
  await currentControls.getByRole('button', { name: 'View controlled device: Hall light' }).click();
  const restoredHall = fullTarget.getByRole('region', { name: 'Device details: Hall light' });
  await restoredHall.getByText('Assignment evidence: Fictional observation').waitFor();

  await combobox('View floor plan', fullTarget).selectOption({ label: 'Sketch fixture floor' });
  const restoredSketchPin = button('Sketch fixture outlet pin · Outlet · Inferred', fullTarget);
  await restoredSketchPin.waitFor();
  const mapGeometry = () => fullTarget.locator('#map-stage').evaluate(stage => {
    const board = stage.getBoundingClientRect();
    const map = stage.parentElement;
    const frame = map.getBoundingClientRect();
    const style = getComputedStyle(map);
    const availableWidth = map.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return { width: board.width, height: board.height, availableWidth, overflow: style.overflowY,
      containsBoard: frame.left <= board.left && frame.top <= board.top && frame.right >= board.right && frame.bottom >= board.bottom,
      hasPageOverflow: document.documentElement.scrollWidth > innerWidth };
  });
  const desktopGeometry = await mapGeometry();
  await fullTarget.setViewportSize({ width: 360, height: 740 });
  const compactGeometry = await mapGeometry();
  assert.ok(compactGeometry.width < desktopGeometry.width);
  for (const geometry of [desktopGeometry, compactGeometry]) {
    assert.equal(geometry.overflow, 'visible');
    assert.equal(geometry.containsBoard, true);
    assert.equal(geometry.hasPageOverflow, false);
    assert.ok(Math.abs(geometry.width - geometry.availableWidth) <= 1);
    assert.ok(Math.abs(geometry.width / geometry.height - 4 / 3) < 0.01);
  }
  assert.equal(await button('Zoom in', fullTarget).isVisible(), false);
  assert.equal(await fullTarget.getByRole('region', { name: 'Room sketch map' }).getAttribute('aria-keyshortcuts'), null);
  assert.deepEqual(await restoredSketchPin.evaluate(pin => [pin.style.left, pin.style.top]), ['45%', '72%']);
  assert.equal(await restoredSketchPin.getAttribute('aria-description'), 'On selected circuit');
  await button('Edit rectangle: Fixture workshop', fullTarget).click();
  const restoredRoom = fullTarget.getByRole('dialog', { name: 'Edit room sketch: Sketch fixture floor' });
  const restoredWidth = restoredRoom.getByRole('spinbutton', { name: 'Width', exact: true });
  assert.equal(await restoredWidth.inputValue(), '690');
  await restoredWidth.fill('575');
  await fullTarget.keyboard.press('Escape');
  await restoredRoom.waitFor({ state: 'hidden' });
  const shape = fullTarget.locator('#saved-sketch .sketch-room');
  assert.deepEqual(await shape.evaluate(room => [room.style.left, room.style.width]), ['31%', '69%']);
  assert.deepEqual(await restoredSketchPin.evaluate(pin => [pin.style.left, pin.style.top]), ['45%', '72%']);
  await fullTarget.setViewportSize({ width: 1280, height: 800 });
  await combobox('View floor plan', fullTarget).selectOption({ label: 'Upstairs' });
  await button('Zoom in', fullTarget).waitFor();
  assert.equal(await fullTarget.getByRole('region', { name: 'Scrollable floor-plan map' })
    .evaluate(map => getComputedStyle(map).overflowY), 'auto');

  await button('Show panel layout', fullTarget).click();
  const restoredLayout = fullTarget.getByRole('region', { name: 'Panel layout', exact: true });
  await restoredLayout.getByText('Slot 2 · Recorded empty', { exact: true }).waitFor();
  await restoredLayout.getByText('Slot 5 · No record', { exact: true }).waitFor();
  await restoredLayout.getByText('No slot', { exact: true }).waitFor();
  assert.equal(await restoredLayout.getByText(/^Slot 6/).count(), 0);
  await button('View assigned room', fullTarget).click();
  assert.equal(await fullTarget.evaluate(() => document.activeElement.id), 'record-' + workspaceWire.records.panelSettings.roomId);
  await restoredLayout.getByRole('button', { name: /^Slot 3 · Linked slots 1 and 3/ }).focus();
  await fullTarget.keyboard.press('Enter');
  assert.equal(await fullTarget.evaluate(() => document.activeElement.id), 'record-legacy-breaker');
  await button('Edit panel positions', fullTarget).click();
  const restoredEditor = fullTarget.getByRole('dialog', { name: 'Edit panel positions', exact: true });
  assert.equal(await restoredEditor.getByRole('combobox', { name: 'Recorded placement' }).inputValue(), 'pair');
  assert.equal(await restoredEditor.getByRole('spinbutton', { name: 'Starting slot' }).inputValue(), '1');
  await restoredEditor.getByRole('combobox', { name: 'Recorded placement' }).selectOption('none');
  await fullTarget.keyboard.press('Escape');
  await restoredEditor.waitFor({ state: 'hidden' });
  await restoredLayout.getByRole('button', { name: /^Slot 3 · Linked slots 1 and 3/ }).waitFor();

  const corruptWorkspace = structuredClone(workspaceWire);
  const badImage = corruptWorkspace.records.floors[1].plan;
  badImage.data = Buffer.from(badImage.data, 'base64').subarray(0, 33).toString('base64');
  badImage.bytes = 33;
  await pickFile(fullTarget, Buffer.from(JSON.stringify(corruptWorkspace)));
  await fullTarget.getByText(/Nothing was imported.*decoded and safely normalized/).waitFor();
  await button('Hall light pin · Light · Verified', fullTarget).waitFor();

  // Incoming JPEG metadata is not retained, even in a hand-carried archive.
  const taggedWorkspace = structuredClone(workspaceWire);
  const taggedSketchFloor = taggedWorkspace.records.floors.find(floor => floor.sketch);
  for (const [roomId, name, x, y] of [
    ['closet-a', 'Closet', 100, 60], ['closet-b', 'Closet', 650, 390],
    ['literal-closet', 'Closet (left 100,   top 60)', 350, 250], ['literal-new-room', 'New room', 50, 420],
  ]) {
    taggedWorkspace.records.rooms.push({ id: roomId, floorId: taggedSketchFloor.id, name });
    taggedSketchFloor.sketch.rooms.push({ roomId, x, y, width: 120, height: 100 });
  }
  const taggedPlan = taggedWorkspace.records.floors[0].plan;
  const identityExif = Buffer.from(exif);
  identityExif[28] = 1;
  const originalJpeg = Buffer.from(taggedPlan.data, 'base64');
  const taggedJpeg = Buffer.concat([originalJpeg.subarray(0, 2), identityExif, originalJpeg.subarray(2)]);
  taggedPlan.data = taggedJpeg.toString('base64');
  taggedPlan.bytes = taggedJpeg.length;
  await button('Move pin: Hall light', fullTarget).click();
  const oldPinForm = fullTarget.locator('#placement-editor');
  const oldX = fullTarget.locator('#pin-x');
  await oldX.fill('93');
  await pickFile(fullTarget, Buffer.from(JSON.stringify(taggedWorkspace)));
  await replaceFull.click();
  await fullDialog.waitFor({ state: 'hidden' });
  await oldPinForm.waitFor({ state: 'hidden' });
  assert.equal(await oldX.inputValue(), '');
  assert.equal(await fullTarget.locator('#placement-title').textContent(), 'Edit pin location');
  const normalizedDownloadReady = fullTarget.waitForEvent('download');
  await button('Download full workspace backup', fullTarget).click();
  const normalizedDownload = await normalizedDownloadReady;
  const normalized = JSON.parse(await readFile(await normalizedDownload.path()));
  assert.equal(Buffer.from(normalized.records.floors[0].plan.data, 'base64').includes(Buffer.from('Exif\u0000\u0000')), false);
  assert.deepEqual(normalized.records.floors.find(floor => floor.sketch).sketch, taggedSketchFloor.sketch);

  // Identical visible names remain separate keyboard targets, including in the picker.
  await combobox('View floor plan', fullTarget).selectOption({ label: 'Sketch fixture floor' });
  await button('Edit rectangle: Closet (left 100, top 60)', fullTarget).waitFor();
  await button('Edit rectangle: Closet (left 100, top 60) (choice 2)', fullTarget).waitFor();
  await button('Edit rectangle: Closet (left 650, top 390)', fullTarget).focus();
  await fullTarget.keyboard.press('Enter');
  const duplicateChoice = restoredRoom.getByRole('combobox', { name: 'Room to draw' });
  assert.equal(await duplicateChoice.inputValue(), 'room:closet-b');
  assert.deepEqual(await duplicateChoice.getByRole('option', { name: /^Closet/ }).allTextContents(),
    ['Closet (left 100, top 60) (choice 2)', 'Closet (left 650, top 390)', 'Closet (left 100,   top 60)']);
  assert.equal(await duplicateChoice.getByRole('option', { name: 'New room', exact: true }).getAttribute('value'), 'new');
  assert.equal(await duplicateChoice.getByRole('option', { name: 'New room (choice 2)', exact: true }).getAttribute('value'),
    'room:literal-new-room');
  assert.equal(await restoredRoom.getByRole('spinbutton', { name: 'Left', exact: true }).inputValue(), '650');
  await fullTarget.keyboard.press('Escape');
  await restoredRoom.waitFor({ state: 'hidden' });

  // Unknown future state cannot be overwritten or deleted as if it were a
  // known workspace, even when the incoming full backup itself is valid.
  await extended.keyboard.press('Escape');
  await extended.getByText(/This workspace contains data this version does not understand/).waitFor();
  assert.equal(await button('Download full workspace backup', extended).isDisabled(), true);
  assert.equal(await button('Delete local workspace', extended).isDisabled(), true);
  await pickFile(extended, workspaceFile);
  const fullBlocked = extended.getByRole('dialog', { name: 'Replace this workspace?' });
  await fullBlocked.getByText(/cannot safely handle/).waitFor();
  assert.equal(await fullBlocked.getByRole('button', { name: 'Replace workspace' }).isDisabled(), true);

  // Array own-properties survive IndexedDB but not JSON. Directory-only
  // export/restore must identify that otherwise invisible future data too.
  const nested = await (await observedContext()).newPage();
  nested.setDefaultTimeout(5_000);
  await seedSnapshot(nested, { schemaVersion: 2, revision: 'nested-0', ...records }, 2);
  await pickFile(nested);
  const nestedRestore = nested.getByRole('dialog', { name: 'Replace this directory?' });
  const nestedConfirm = nestedRestore.getByRole('button', { name: 'Replace directory' });
  await nestedRestore.waitFor();
  assert.equal(await nestedConfirm.isEnabled(), true);
  await nested.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('breaker-guru');
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('workspaces', 'readwrite');
      const store = tx.objectStore('workspaces');
      const read = store.get('sample');
      read.onsuccess = () => {
        const snapshot = read.result;
        snapshot.breakers[0].positions.futureLayout = { projection: 'future fields' };
        store.put(snapshot, 'sample');
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
    open.onerror = () => reject(open.error);
  }));
  // The file was previewed before the foreign field arrived. Its revision
  // is deliberately unchanged, so the transactional shape guard must stop it.
  await nestedConfirm.click();
  await nestedRestore.getByText(/Restore is blocked.*cannot replace/).waitFor();
  assert.equal(await nestedConfirm.isDisabled(), true);
  await nested.reload();
  const nestedReady = nested.waitForEvent('download');
  await button('Download partial directory backup', nested).click();
  const nestedDownload = await nestedReady;
  const nestedText = await readFile(await nestedDownload.path(), 'utf8');
  assert.equal(JSON.parse(nestedText).partial, true);
  assert.doesNotMatch(nestedText, /futureLayout|future fields/);
  await pickFile(nested);
  await nestedRestore.getByText(/Restore is blocked.*cannot replace/).waitFor();
  assert.equal(await nestedConfirm.isDisabled(), true);
  await nested.reload();
  const stillStored = await nested.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('breaker-guru');
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('workspaces');
      const read = tx.objectStore('workspaces').get('sample');
      tx.oncomplete = () => { db.close(); resolve(read.result.breakers[0].positions.futureLayout); };
      tx.onabort = () => reject(tx.error);
    };
    open.onerror = () => reject(open.error);
  }));
  assert.deepEqual(stillStored, { projection: 'future fields' });

  // The stale preview and an actual denied write must both preserve images.
  const writer = await fullContext.newPage();
  writer.setDefaultTimeout(5_000);
  await writer.goto(url);
  await pickFile(fullTarget, workspaceFile);
  await fullDialog.waitFor();
  await button('Edit breaker: 2, 4 · Study', writer).click();
  await writer.getByLabel('Existing panel label (optional)').fill('New local label');
  await button('Save', writer).click();
  await writer.getByRole('dialog').waitFor({ state: 'hidden' });
  await replaceFull.click();
  await fullDialog.getByText(/Not restored.*changed in another tab/).waitFor();
  await fullTarget.reload();
  await fullTarget.getByText('Panel label: New local label').waitFor();
  assert.deepEqual(await dimensions(groundPlan), [48, 80]);
  await pickFile(fullTarget, workspaceFile);
  await fullDialog.waitFor();
  await fullTarget.evaluate(() => {
    Object.defineProperty(window, 'indexedDB', { get() { throw new Error('Storage denied'); } });
  });
  await replaceFull.click();
  await fullDialog.getByText(/Not restored.*No changes were applied/).waitFor();
  await fullTarget.reload();
  await fullTarget.getByText('Panel label: New local label').waitFor();
  assert.deepEqual(await dimensions(groundPlan), [48, 80]);

  const erase = fullTarget.getByRole('dialog', { name: 'Delete local workspace?' });
  const beginErase = () => button('Delete local workspace', fullTarget).click();
  const eraseConfirm = erase.getByRole('button', { name: 'Delete workspace permanently' });
  await button('Move pin: West wall', fullTarget).click();
  await oldX.fill('83');
  await beginErase();
  await erase.getByRole('textbox', { name: 'Type DELETE to confirm' }).fill('delete');
  assert.equal(await eraseConfirm.isDisabled(), true);
  await fullTarget.keyboard.press('Escape');
  await erase.waitFor({ state: 'hidden' });
  assert.deepEqual(await dimensions(groundPlan), [48, 80]);
  assert.equal(await oldPinForm.isVisible(), true);
  assert.equal(await oldX.inputValue(), '83');

  await beginErase();
  await erase.getByRole('textbox', { name: 'Type DELETE to confirm' }).fill('DELETE');
  await fullTarget.evaluate(() => {
    Object.defineProperty(window, 'indexedDB', { get() { throw new Error('Storage denied'); } });
  });
  await eraseConfirm.click();
  await erase.getByText(/Not deleted.*Records and images are unchanged/).waitFor();
  assert.equal(await oldX.inputValue(), '83');
  await fullTarget.reload();
  await fullTarget.getByText('Panel label: New local label').waitFor();
  assert.deepEqual(await dimensions(groundPlan), [48, 80]);

  await button('Move pin: West wall', fullTarget).click();
  await oldX.fill('91');
  await beginErase();
  await erase.getByRole('textbox', { name: 'Type DELETE to confirm' }).fill('DELETE');
  await eraseConfirm.click();
  await erase.waitFor({ state: 'hidden' });
  await oldPinForm.waitFor({ state: 'hidden' });
  assert.equal(await oldX.inputValue(), '');
  assert.equal(await fullTarget.locator('#placement-title').textContent(), 'Edit pin location');
  await fullTarget.reload();
  await fullTarget.getByText('0 of 0 devices').waitFor();
  await fullTarget.getByText(/No floor-plan image/).waitFor();
  const remainingKeys = await fullTarget.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('breaker-guru');
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('workspaces');
      const keys = tx.objectStore('workspaces').getAllKeys();
      tx.oncomplete = () => { db.close(); resolve(keys.result); };
      tx.onabort = () => reject(tx.error);
    };
    open.onerror = () => reject(open.error);
  }));
  assert.deepEqual(remainingKeys, ['workspace-reset-revision']);
  await button('Save', emptyTab).click();
  await emptyTab.getByText(/Not saved.*another tab/).waitFor();
  await button('View details: Workspace switch').waitFor();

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

  finishPhase('workspace handoff and recovery');
  // An overflowing preview opens at the decision heading, not at Delete.
  const tallPage = await (await observedContext({ viewport: { width: 360, height: 640 } })).newPage();
  tallPage.setDefaultTimeout(5_000);
  await seedSnapshot(tallPage, { ...legacy, breakers: [
    ...legacy.breakers,
    { id: 'fixture-ambiguous', panelId: 'main', name: 'Fixture alias', position: '02', amps: 20 },
    { id: 'fixture-custom', panelId: 'main', name: 'Fixture custom', position: 'A-3', amps: null },
  ], outlets: Array.from({ length: 30 }, (_, index) => ({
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
  await button('Show panel layout', tallPage).click();
  const tallLayout = tallPage.getByRole('region', { name: 'Panel layout', exact: true });
  await tallLayout.getByText('Slot 2 · Conflicting entries', { exact: true }).waitFor();
  assert.equal(await tallLayout.getByText('Matches another entry for the same slot').count(), 2);
  await tallLayout.getByText('Not a positive whole-number label').waitFor();
  await tallLayout.getByRole('button', { name: /^Entered position: 2/ }).click();
  assert.equal(await tallPage.evaluate(() => document.activeElement.id), 'record-legacy-breaker');
  assert.equal(await button('Select circuit: 2 · Study', tallPage).getAttribute('aria-pressed'), 'true');

  assert.equal(await tallPage.evaluate(() => new Promise(resolve => {
    const older = indexedDB.open('breaker-guru', 5);
    older.onerror = () => resolve(older.error.name);
    older.onsuccess = () => { older.result.close(); resolve('unexpectedly opened'); };
  })), 'VersionError');

  const printPage = await (await observedContext({ viewport: { width: 360, height: 640 } })).newPage();
  printPage.setDefaultTimeout(5_000);
  const printRows = Array.from({ length: 52 }, (_, index) => ({
    id: 'print-device-' + index, floorId: index ? 'print-upper-floor' : 'ground',
    roomId: index ? 'print-room' : null, name: 'Fixture ' + String(index).padStart(2, '0'),
    kind: 'Light', assignment: { breakerId: index ? 'print-large' : 'print-small',
      confidence: index ? 'inferred' : 'verified', evidence: 'PRIVATE-EVIDENCE print' },
  }));
  await seedSnapshot(printPage, {
    schemaVersion: 2, revision: 'print-r', homeAddress: 'PRIVATE-HOME-DETAIL',
    floors: [{ id: 'ground', name: 'Ground floor' }, { id: 'print-upper-floor', name: 'Second floor' }],
    rooms: [{ id: 'print-room', floorId: 'print-upper-floor', name: 'Fixture hall' }],
    breakers: [
      { id: 'print-large', panelId: 'main', positions: ['10', '12'], name: 'Upper fixtures',
        panelLabel: 'Recorded panel text', amps: 15, poles: 2 },
      { id: 'print-small', panelId: 'main', positions: ['2'], name: 'Ground fixtures',
        panelLabel: null, amps: null, poles: null },
    ],
    points: [...printRows, { id: 'print-unassigned', floorId: 'ground', roomId: null, kind: 'Outlet',
      name: 'PRIVATE-UNASSIGNED-DEVICE', assignment: null }],
  }, 3, [...png]);
  // Printing without opening the dedicated preview must not expose the app.
  await printPage.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await printPage.emulateMedia({ media: 'print' });
  const paper = printPage.locator('#panel-print-output');
  await paper.getByText(/No workspace data was printed/).waitFor();
  assert.equal(await printPage.locator('main').isVisible(), false);
  await printPage.emulateMedia({ media: 'screen' });

  const printLauncher = button('Preview panel print', printPage);
  await printLauncher.focus();
  await printPage.keyboard.press('Enter');
  const printPreview = printPage.getByRole('dialog', { name: 'Panel print preview' });
  await printPreview.getByText('Unassigned devices: 1 · Inferred links (not verified): 51').waitFor();
  assert.equal(await printPreview.getByRole('heading', { name: 'Panel print preview' })
    .evaluate(title => document.activeElement === title), true);
  await printPreview.getByText('Rating not recorded', { exact: true }).waitFor();
  assert.equal(await printPreview.getByText('15 A', { exact: true }).count(), 51);
  assert.equal(await printPreview.getByText('Light · Second floor · Fixture hall', { exact: true }).count(), 51);
  assert.equal(await printPreview.getByText('Verified', { exact: true }).count(), 1);
  assert.equal(await printPreview.getByText('Inferred', { exact: true }).count(), 51);
  const positions = await printPreview.locator('tbody tr').evaluateAll(rows => rows.map(row => row.cells[0].textContent));
  assert.deepEqual(positions.slice(0, 2), ['2', '10, 12']);
  assert.equal(await printPreview.getByRole('img').count(), 0);
  assert.doesNotMatch(await printPreview.innerText(), /PRIVATE-[A-Z-]+/);

  // Follow the real print button through beforeprint without opening the OS
  // dialog. Then generate the actual PDF to check Chrome paginates the sheet.
  await printPage.evaluate(() => {
    const nativePrint = window.print;
    window.print = () => {
      window.dispatchEvent(new Event('beforeprint'));
      window.print = nativePrint;
    };
  });
  await printPreview.getByRole('button', { name: 'Print or save as PDF' }).click();
  await printPage.emulateMedia({ media: 'print' });
  await paper.getByText('Main panel · Breaker directory').waitFor();
  assert.equal(await printPreview.isVisible(), false);
  assert.equal(await printPage.locator('main').isVisible(), false);
  assert.equal(await paper.locator('thead').evaluate(header => getComputedStyle(header).display), 'table-header-group');
  assert.equal(await paper.locator('tbody tr').first().evaluate(row => getComputedStyle(row).breakInside), 'avoid');
  assert.equal(await paper.getByRole('img').count(), 0);
  assert.doesNotMatch(await paper.innerText(), /PRIVATE-[A-Z-]+|Panel print preview/);
  const pdf = await printPage.pdf({ format: 'Letter', preferCSSPageSize: true });
  assert.ok((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length >= 2);
  await printPage.emulateMedia({ media: 'screen' });
  await printPage.keyboard.press('Escape');
  await printPreview.waitFor({ state: 'hidden' });
  await printPage.waitForFunction(() => document.activeElement.id === 'open-print-preview',
    undefined, { timeout: 3000 });
  await printPage.emulateMedia({ media: 'print' });
  await paper.getByText(/No workspace data was printed/).waitFor();
  assert.equal(await paper.getByRole('table').count(), 0);

  const cleanupPage = await (await observedContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true })).newPage();
  cleanupPage.setDefaultTimeout(5_000);
  await seedSnapshot(cleanupPage, {
    schemaVersion: 2,
    revision: 'cleanup-r',
    floors: [
      { id: 'ground', name: 'Ground floor' },
      { id: 'cleanup-upper', name: 'Upper sketch', sketch: { width: 1000, height: 750,
        rooms: [{ roomId: 'cleanup-room', x: 100, y: 100, width: 250, height: 200 }] } },
    ],
    rooms: [{ id: 'cleanup-room', floorId: 'cleanup-upper', name: 'Utility loft' }],
    panelSettings: { roomId: 'cleanup-room', slotCount: 20 },
    breakers: [
      { id: 'b-12', panelId: 'main', positions: ['12'], name: 'Loft', panelLabel: null, amps: 15, poles: 1 },
      { id: 'b-2', panelId: 'main', positions: ['2'], name: 'Kitchen', panelLabel: null, amps: 20, poles: 1 },
      { id: 'b-10', panelId: 'main', positions: ['10'], name: 'Hall', panelLabel: null, amps: 15, poles: 1 },
    ],
    points: [
      { id: 'p-ground', floorId: 'ground', roomId: null, name: 'Ground outlet', kind: 'Outlet',
        placement: { x: 0.4, y: 0.5 }, assignment: { breakerId: 'b-2', confidence: 'verified', evidence: 'Fictional' } },
      { id: 'p-switch', floorId: 'ground', roomId: null, name: 'Entry switch', kind: 'Switch',
        switchDetails: { role: 'Single-pole', style: null, targets: ['p-ground', 'p-loft'] }, assignment: null },
      { id: 'p-loft', floorId: 'cleanup-upper', roomId: 'cleanup-room', name: 'Loft light', kind: 'Light',
        placement: { x: 0.25, y: 0.3 }, assignment: { breakerId: 'b-12', confidence: 'inferred', evidence: null } },
    ],
  }, 6, [...png]);

  // Verify consistent panel-position ordering across breaker dropdowns.
  await cleanupPage.getByText('3 of 3 devices').waitFor();
  const circuitLabels = await cleanupPage.locator('#filter-circuit option').allTextContents();
  assert.deepEqual(circuitLabels, ['Any circuit', 'Unassigned', '2 · Kitchen', '10 · Hall', '12 · Loft']);
  await button('Add device', cleanupPage).click();
  const assignLabels = await cleanupPage.locator('#assignment option').allTextContents();
  assert.deepEqual(assignLabels, ['Unassigned', '2 · Kitchen', '10 · Hall', '12 · Loft']);
  await cleanupPage.keyboard.press('Escape');
  await cleanupPage.getByRole('dialog').waitFor({ state: 'hidden' });
  await button('Edit panel positions', cleanupPage).click();
  const panelPickerLabels = await cleanupPage.locator('#panel-position-breaker option').allTextContents();
  assert.deepEqual(panelPickerLabels, ['Choose a breaker', '2 · Kitchen', '10 · Hall', '12 · Loft']);
  await cleanupPage.keyboard.press('Escape');
  await cleanupPage.getByRole('dialog').waitFor({ state: 'hidden' });

  // Clear an individual pin on a sketch floor without deleting the device.
  await combobox('View floor plan', cleanupPage).selectOption({ label: 'Upper sketch' });
  await button('Move pin: Loft light', cleanupPage).click();
  await button('Clear pin…', cleanupPage).click();
  await cleanupPage.getByText(/Clearing this pin removes only its location/).waitFor();
  await button('Keep editing', cleanupPage).click();
  assert.equal(await button('Save pin location', cleanupPage).isVisible(), true);
  await button('Clear pin…', cleanupPage).click();
  await button('Clear pin', cleanupPage).click();
  await cleanupPage.getByText(/Pin location cleared/).waitFor();
  await cleanupPage.reload();
  await combobox('View floor plan', cleanupPage).selectOption({ label: 'Upper sketch' });
  await button('Place pin: Loft light', cleanupPage).waitFor();

  // Remove a floor-plan image with preview; cancel preserves, confirm clears pins while keeping devices.
  await combobox('View floor plan', cleanupPage).selectOption({ label: 'Ground floor' });
  await button('Remove floor-plan image', cleanupPage).click();
  const removePlanDialog = cleanupPage.getByRole('dialog', { name: 'Remove floor-plan image?' });
  await removePlanDialog.getByText('Pin cleared: Ground outlet · Ground floor', { exact: true }).waitFor();
  await removePlanDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await removePlanDialog.waitFor({ state: 'hidden' });
  await button('Move pin: Ground outlet', cleanupPage).waitFor();
  await button('Remove floor-plan image', cleanupPage).click();
  await removePlanDialog.getByRole('button', { name: 'Remove floor-plan image', exact: true }).click();
  await removePlanDialog.waitFor({ state: 'hidden' });
  await cleanupPage.reload();
  await button('Edit device: Ground outlet', cleanupPage).waitFor();
  assert.equal(await button('Remove floor-plan image', cleanupPage).isVisible(), false);
  assert.equal(await button('Show on map: Ground outlet', cleanupPage).count(), 0);

  // Delete a non-switch device and confirm incoming switch link cleanup.
  await button('Delete device: Ground outlet', cleanupPage).click();
  const deleteDeviceDialog = cleanupPage.getByRole('dialog', { name: 'Delete device?' });
  await deleteDeviceDialog.getByText('Switch link removed: Entry switch · Ground floor', { exact: true }).waitFor();
  await deleteDeviceDialog.getByRole('button', { name: 'Delete device', exact: true }).click();
  await deleteDeviceDialog.waitFor({ state: 'hidden' });
  await cleanupPage.reload();
  await button('View details: Entry switch', cleanupPage).waitFor();
  assert.equal(await button('Edit device: Ground outlet', cleanupPage).count(), 0);
  await button('View details: Entry switch', cleanupPage).click();
  assert.equal(await cleanupPage.locator('#device-detail').getByText('Ground outlet').count(), 0);
  await cleanupPage.locator('#device-detail').getByRole('button', { name: 'View controlled device: Loft light' }).waitFor();

  // Room and floor deletions guard the configured main panel room until unassigned.
  await button('Delete room: Utility loft on Upper sketch', cleanupPage).click();
  const deleteRoomDialog = cleanupPage.getByRole('dialog', { name: 'Delete room?' });
  await deleteRoomDialog.getByText(/main panel is assigned to this room/).waitFor();
  assert.equal(await deleteRoomDialog.getByRole('button', { name: 'Delete room', exact: true }).isDisabled(), true);
  await cleanupPage.keyboard.press('Escape');
  await deleteRoomDialog.waitFor({ state: 'hidden' });

  await button('Delete floor: Upper sketch', cleanupPage).click();
  const deleteFloorDialog = cleanupPage.getByRole('dialog', { name: 'Delete floor?' });
  await deleteFloorDialog.getByText(/main panel is assigned to Utility loft/).waitFor();
  assert.equal(await deleteFloorDialog.getByRole('button', { name: 'Delete floor', exact: true }).isDisabled(), true);
  await cleanupPage.keyboard.press('Escape');
  await deleteFloorDialog.waitFor({ state: 'hidden' });

  await button('Configure main panel', cleanupPage).click();
  const panelConfig = cleanupPage.getByRole('dialog', { name: 'Configure main panel', exact: true });
  await panelConfig.getByRole('combobox', { name: 'Panel room' }).selectOption('');
  await panelConfig.getByRole('button', { name: 'Save panel settings' }).click();
  await panelConfig.waitFor({ state: 'hidden' });

  await button('Delete room: Utility loft on Upper sketch', cleanupPage).click();
  await deleteRoomDialog.getByText('Loft light · Upper sketch · Utility loft', { exact: true }).waitFor();
  await deleteRoomDialog.getByText('Sketch rectangle on Upper sketch will be removed.', { exact: true }).waitFor();
  await deleteRoomDialog.getByRole('button', { name: 'Delete room', exact: true }).click();
  await deleteRoomDialog.waitFor({ state: 'hidden' });
  await cleanupPage.reload();
  await cleanupPage.getByText('Light · Upper sketch · No room').waitFor();
  assert.equal(await button('Delete room: Utility loft on Upper sketch', cleanupPage).count(), 0);
  await combobox('View floor plan', cleanupPage).selectOption({ label: 'Upper sketch' });
  // Both its pin and its sketch rectangle are gone, so the empty sketch can now be removed.
  await button('Remove empty room sketch', cleanupPage).waitFor();

  await button('Delete floor: Upper sketch', cleanupPage).click();
  await deleteFloorDialog.getByText('Device removed: Loft light · Upper sketch', { exact: true }).waitFor();
  await deleteFloorDialog.getByText('Switch link updated: Entry switch · Ground floor', { exact: true }).waitFor();
  await deleteFloorDialog.getByRole('button', { name: 'Delete floor', exact: true }).click();
  await deleteFloorDialog.waitFor({ state: 'hidden' });
  await cleanupPage.reload();
  await button('Delete floor: Ground floor', cleanupPage).waitFor();
  assert.equal(await button('Delete floor: Upper sketch', cleanupPage).count(), 0);
  assert.equal(await button('Delete floor: Ground floor', cleanupPage).isDisabled(), true);
  assert.equal(await cleanupPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  finishPhase('delete devices, rooms, floors, pins, and floor-plan images');

  const invalid = { ...legacy, outlets: [{ ...legacy.outlets[0], breakerId: 'missing' }] };
  const invalidPage = await (await observedContext()).newPage();
  invalidPage.setDefaultTimeout(5_000);
  await seedSnapshot(invalidPage, invalid);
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
  assert.ok(staticRequests > 0, 'The observer must see actual app requests.');
  assert.deepEqual(unexpected, [], 'No non-static, external, query-bearing, body-bearing, or WebSocket requests.');
  finishPhase('delete preview, layout fallback, and print');
  console.log('Workspace pilot: Chrome ' + browser.version() + ', 360×740 touch → 1280×800 desktop; ' +
    staticRequests + ' local static GET requests, zero unexpected network requests.');
});
