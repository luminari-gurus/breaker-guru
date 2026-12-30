import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { chromium } from 'playwright-core';
import './circuit-selection.browser.mjs';
import './entry-location.browser.mjs';
import './narrow-zoom-reflow.browser.mjs';

const legacy = {
  revision: 'legacy',
  breakers: [{ id: 'legacy-breaker', panelId: 'main', name: 'Study', position: '2', amps: null }],
  outlets: [{ id: 'legacy-point', floorId: 'ground', name: 'West wall', breakerId: 'legacy-breaker' }],
};

const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png' };

test('local directory browser flows pass in parallel with zero unexpected network requests', async t => {
  const started = performance.now();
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

  // Passive network observer shared across all parallel contexts.
  const staticPaths = new Set(['/', '/fixture', ...builtPaths]);
  let staticRequests = 0;
  const unexpected = [];
  const observedContext = async options => {
    const context = await browser.newContext(options);
    context.setDefaultTimeout(5_000);
    context.on('request', request => {
      const target = new URL(request.url());
      const method = request.method();
      const noPayload = request.postData() === null;
      if (target.protocol === 'blob:' && target.origin === url && method === 'GET' && noPayload) return;
      if (target.origin === url && staticPaths.has(target.pathname) &&
          method === 'GET' && !target.search && noPayload) {
        staticRequests++;
      } else {
        unexpected.push({
          type: request.resourceType(), method, sameOrigin: target.origin === url,
          staticAsset: staticPaths.has(target.pathname), query: Boolean(target.search), payload: !noPayload,
        });
      }
    });
    context.on('page', tab => tab.on('websocket', () => unexpected.push({ type: 'websocket' })));
    return context;
  };

  const button = (name, tab) => tab.getByRole('button', { name, exact: true });
  const combobox = (name, tab) => tab.getByRole('combobox', { name, exact: true });
  const filterSummary = tab => tab.locator('#filter-summary');
  const submit = async tab => {
    await button('Save', tab).click();
    await tab.getByRole('dialog').waitFor({ state: 'hidden' });
  };
  const seedSnapshot = async (tab, snapshot, version = 7, images = {}) => {
    await tab.goto(url + '/fixture');
    await tab.evaluate(({ data, version, images }) => new Promise((resolve, reject) => {
      for (const floor of data.floors ?? []) {
        const asset = images[floor.id];
        if (asset) {
          floor.plan = {
            blob: new Blob([Uint8Array.from(asset.bytes)], { type: asset.type }),
            width: asset.width, height: asset.height,
          };
        }
      }
      const request = indexedDB.open('breaker-guru', version);
      request.onupgradeneeded = () => request.result.createObjectStore('workspaces').put(data, 'sample');
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => reject(request.error);
    }), { data: snapshot, version, images });
    await tab.goto(url);
  };

  // Encode tiny abstract PNG and EXIF-rotated JPEG fixtures once.
  const fixtureContext = await observedContext();
  const fixturePage = await fixtureContext.newPage();
  const encodedImage = async (mime, width, height) => Buffer.from(await fixturePage.evaluate(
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
  await fixtureContext.close();

  const runPhase = async (name, fn) => {
    const phaseStarted = performance.now();
    try {
      await fn();
      console.log('Browser phase: ' + name + ' (' + ((performance.now() - phaseStarted) / 1000).toFixed(1) + 's)');
    } catch (error) {
      console.error('Browser phase failed: ' + name, error);
      throw error;
    }
  };

  // Run independent browser scenarios concurrently in isolated contexts.
  const outcomes = await Promise.allSettled([
    runPhase('manage recorded controllers from a light', async () => {
      const context = await observedContext({ viewport: { width: 360, height: 740 } });
      try {
        const page = await context.newPage();
        const base = { floorId: 'f', roomId: null, assignment: null };
        await seedSnapshot(page, {
          schemaVersion: 2, revision: 'controllers', floors: [{ id: 'f', name: 'Main' }],
          rooms: [{ id: 'r', floorId: 'f', name: 'Loft' }], breakers: [],
          points: [
            { ...base, id: 'lamp', name: 'Lamp', kind: 'Light' },
            { ...base, id: 'a', name: 'Entry', kind: 'Switch',
              switchDetails: { role: null, style: null, targets: ['lamp'] } },
            { ...base, id: 'b', roomId: 'r', name: 'Landing', kind: 'Switch' },
          ],
        });
        const stale = await context.newPage();
        await stale.goto(url);
        const manage = 'Manage controlling switches';
        const save = 'Save controlling switches';
        const focusReturned = tab => tab.waitForSelector('#manage-switch-controls:focus');
        for (const tab of [stale, page]) {
          await button('View details: Lamp · Main · No room', tab).click();
          await button(manage, tab).click();
          const list = tab.locator('#switch-target-list');
          assert.deepEqual(await list.locator('legend').allTextContents(), ['Main · No room', 'Main · Loft']);
          const entry = list.getByRole('checkbox', { name: /Entry/ });
          assert.equal(await entry.isChecked(), true);
          assert.equal(await list.getByRole('checkbox', { name: /Landing/ }).isChecked(), false);
          await entry.uncheck();
        }
        await page.getByRole('searchbox', { name: /Search switches/ }).fill('loft');
        await page.locator('#switch-target-list').getByRole('checkbox', { name: /Landing/ }).check();
        await page.locator('#switch-target-search').fill('Entry');
        await page.locator('#switch-target-count').getByText(/1 hidden by search/).waitFor();
        await button(save, page).click();
        await focusReturned(page);
        await page.locator('#record-b').getByText('Recorded controls: 1 — Lamp · Main · No room').waitFor();
        await button(save, stale).click();
        await stale.locator('#switch-error').getByText(/Not saved.*another tab/).waitFor();
        assert.equal(await button(save, stale).isDisabled(), true);
        await button('Cancel', stale.locator('#switch-editor')).click();
        await focusReturned(stale);
        await page.reload();
        await button('View details: Lamp · Main · No room', page).click();
        await button('View controlling switch: Landing · Main · Loft', page).waitFor();
        assert.equal(await page.getByRole('button', { name: /View controlling switch: Entry/ }).count(), 0);
      } finally {
        await context.close();
      }
    }),
    runPhase('keyboard focus after record edits', async () => {
      const context = await observedContext();
      try {
        const page = await context.newPage();
        await seedSnapshot(page, legacy, 1);
        await page.getByText('1 of 1 devices').waitFor();
        const enter = async selector => {
          const target = page.locator(selector);
          await target.waitFor();
          await target.press('Enter');
        };
        const focused = async selector => assert.equal(await page.evaluate(
          value => document.activeElement.matches(value), selector), true, selector);
        const save = async name => {
          await page.locator('#name').fill(name);
          await enter('#save');
          await page.locator('#editor').waitFor({ state: 'hidden' });
        };

        await enter('a[href="#locations"]');
        await focused('#locations');
        await page.keyboard.press('Tab');
        await focused('#add-room');
        await page.keyboard.press('Enter');
        await save('Studio');
        await focused('#location-list li');
        const room = await page.evaluate(() => document.activeElement.id);
        await enter('#' + room + ' .breaker-actions button:first-child');
        await save('Gallery');
        await focused('#' + room);

        await enter('#panel-layout-toggle');
        await enter('[data-slots="2"] .link');
        await page.keyboard.press('Escape');
        await focused('[data-slots="2"] .link');
        await page.keyboard.press('Enter');
        await enter('#panel-position-save');
        await page.locator('#panel-position-editor').waitFor({ state: 'hidden' });
        await focused('[data-slots="2"] button');
        await enter('[data-slots="1"] button');
        await enter('#panel-position-add');
        await save('Gallery lights');
        await focused('[data-slots="1"] button');

        await enter('#blank-sketch-action');
        await enter('#edit-room-sketch');
        await page.locator('#sketch-room-name').fill('Studio');
        await enter('#sketch-room-save');
        await page.locator('#room-sketch-editor').waitFor({ state: 'hidden' });
        await focused('[data-sketch-room]');
        await page.keyboard.press('Enter');
        await page.keyboard.press('Escape');
        await focused('[data-sketch-room]');
        await page.keyboard.press('Enter');
        await page.locator('#sketch-room-name').fill('Atelier');
        await enter('#sketch-room-save');
        await page.locator('#room-sketch-editor').waitFor({ state: 'hidden' });
        await focused('[data-sketch-room]');
        assert.match(await page.locator('[data-sketch-room]').innerText(), /Atelier/);

        const original = '[data-edit-record="legacy-point"]';
        await enter(original);
        await page.keyboard.press('Escape');
        await focused(original);
        await page.keyboard.press('Enter');
        await enter('#cancel');
        await focused(original);
        await enter('#map-add-device');
        await page.locator('#name').fill('Desk');
        await enter('#save-another');
        await page.locator('#editor-status').getByText(/Saved Desk/).waitFor();
        await focused('#name');
        assert.equal(await page.locator('#status').innerText(), '');
        await save('West wall');
        await focused('[data-edit-record]:not([data-edit-record="legacy-point"])');
        assert.match(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), /West wall/);
        await enter(original);
        const count = await page.locator('#device-count').evaluateHandle(node => node.firstChild);
        await save('East wall');
        await focused(original);
        assert.equal(await count.evaluate(node => node.isConnected), true, 'unchanged count retained its text node');
        await page.locator('#search').fill('East wall');
        await enter(original);
        await save('North wall');
        await focused('#map-add-device');
        assert.equal(await page.locator('#search').inputValue(), 'East wall');
      } finally {
        await context.close();
      }
    }),

    // 1. Legacy v1->v8 upgrade, directory entry, search/filters, bulk assign,
    // safe delete/cleanup flows, cross-tab conflict, and storage failure.
    runPhase('directory, bulk, safe deletes, and conflicts', async () => {
      const context = await observedContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
      try {
        const page = await context.newPage();
        await seedSnapshot(page, legacy, 1);
        const devices = page.getByRole('region', { name: 'Devices', exact: true });
        await page.getByText('Rating unknown · Pole count unknown').waitFor();

        // Confirm v1 -> v8 migration preserved IDs and revision.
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
        assert.deepEqual(upgraded, [8, 2, 'legacy']);

        // Add floor, room, breakers (out of numeric order), and devices.
        await button('Add floor', page).click();
        await page.getByLabel('Name', { exact: true }).fill('Upstairs');
        await submit(page);
        await button('Add room', page).click();
        await page.getByLabel('Name', { exact: true }).fill('Landing');
        await combobox('Floor', page).selectOption({ label: 'Upstairs' });
        await submit(page);
        await button('Add breaker', page).click();
        await page.getByLabel('Name', { exact: true }).fill('Loft');
        await page.getByLabel('Panel positions (one per line)').fill('12');
        await submit(page);
        await button('Add breaker', page).click();
        await page.getByLabel('Name', { exact: true }).fill('Hall');
        await page.getByLabel('Panel positions (one per line)').fill('10');
        await submit(page);

        // Breaker dropdowns sort naturally by panel position.
        assert.deepEqual(
          await page.locator('#filter-circuit option').allTextContents(),
          ['Any circuit', 'Unassigned', '2 · Study', '10 · Hall', '12 · Loft'],
        );

        await button('Add device', page).click();
        await page.getByLabel('Name', { exact: true }).fill('Hall light');
        await combobox('Floor', page).selectOption({ label: 'Upstairs' });
        await combobox('Room (optional)', page).selectOption({ label: 'Landing · Upstairs' });
        await combobox('Device type', page).selectOption('Light');
        await submit(page);
        await button('Add device', page).click();
        await page.getByLabel('Name', { exact: true }).fill('Entry switch');
        // New devices start where the last one was saved.
        const floorField = combobox('Floor', page);
        const roomField = combobox('Room (optional)', page);
        const chosen = field => field.evaluate(select => select.selectedOptions[0].text);
        assert.deepEqual([await chosen(floorField), await chosen(roomField)], ['Upstairs', 'Landing · Upstairs']);
        await floorField.selectOption({ label: 'Ground floor' });
        assert.equal(await chosen(roomField), 'No room');
        await combobox('Device type', page).selectOption('Switch');
        await submit(page);

        // Manual reassignment must never carry verified evidence to a different circuit.
        const hallCard = devices.locator('article').filter({
          has: page.getByRole('heading', { name: 'Hall light', exact: true }),
        });
        await button('Edit device: Hall light · Upstairs · Landing', page).click();
        await combobox('Breaker', page).selectOption({ label: '2 · Study' });
        await submit(page);
        await hallCard.getByText('Inferred', { exact: true }).waitFor();
        await button('Edit device: Hall light · Upstairs · Landing', page).click();
        await combobox('Confidence', page).selectOption('verified');
        await page.getByRole('textbox', { name: 'Evidence note (optional)' }).fill('Manual verification of Study');
        await submit(page);
        await page.reload();
        await button('Hall light · Upstairs · Landing · Verified', page).waitFor();
        await page.getByText('Evidence: Manual verification of Study', { exact: true }).waitFor();
        // Changing the breaker must warn before saving, naming the previous breaker.
        await button('Edit device: Hall light · Upstairs · Landing', page).click();
        const evidenceWarning = page.locator('#evidence-warning');
        await combobox('Breaker', page).selectOption({ label: '10 · Hall' });
        assert.equal(await evidenceWarning.isVisible(), true);
        assert.match(await evidenceWarning.textContent(),
          /verified status and evidence note recorded on 2 · Study/);
        // Cancel leaves the recorded verification untouched.
        await button('Cancel', page).click();
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        await button('Hall light · Upstairs · Landing · Verified', page).waitFor();
        // Switching back before saving restores the draft evidence and drops the warning.
        await button('Edit device: Hall light · Upstairs · Landing', page).click();
        await combobox('Breaker', page).selectOption({ label: '10 · Hall' });
        await combobox('Breaker', page).selectOption({ label: '2 · Study' });
        assert.equal(await evidenceWarning.isVisible(), false);
        assert.equal(await combobox('Confidence', page).isVisible(), true);
        assert.equal(await page.getByRole('textbox', { name: 'Evidence note (optional)' }).inputValue(),
          'Manual verification of Study');
        await combobox('Breaker', page).selectOption({ label: '10 · Hall' });
        assert.equal(await evidenceWarning.isVisible(), true);
        assert.equal(await combobox('Confidence', page).isVisible(), false);
        await submit(page);
        await page.reload();
        await button('Hall light · Upstairs · Landing · Inferred', page).waitFor();
        assert.equal(await page.getByText('Evidence: Manual verification of Study', { exact: true }).count(), 0);
        const reassigned = await page.evaluate(() => new Promise((resolve, reject) => {
          const open = indexedDB.open('breaker-guru');
          open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction('workspaces');
            const read = tx.objectStore('workspaces').get('sample');
            tx.oncomplete = () => {
              db.close();
              const { points, breakers } = read.result;
              const assignment = points.find(point => point.name === 'Hall light').assignment;
              resolve({ assignment, hallId: breakers.find(breaker => breaker.name === 'Hall').id });
            };
            tx.onabort = () => reject(tx.error);
          };
          open.onerror = () => reject(open.error);
        }));
        assert.deepEqual(reassigned.assignment, {
          breakerId: reassigned.hallId, confidence: 'inferred', evidence: null,
        });
        await button('Edit device: Hall light · Upstairs · Landing', page).click();
        // Return it to unassigned for the independent bulk-assignment scenario.
        await combobox('Breaker', page).selectOption({ label: 'Unassigned' });
        // Nothing recorded would be lost, so no warning appears.
        assert.equal(await page.locator('#evidence-warning').isVisible(), false);
        await submit(page);
        await hallCard.getByText('Unassigned', { exact: true }).waitFor();

        // Link switch to Hall light and West wall, independent of breaker links.
        await button('View details: Entry switch · Ground floor · No room', page).click();
        // Details open right after their card, clear of the sticky bar, and close back to it.
        const cardBeforeDetail = () => page.evaluate(() =>
          document.querySelector('#device-detail').previousElementSibling?.querySelector('h3')?.textContent);
        assert.equal(await cardBeforeDetail(), 'Entry switch');
        assert.ok(await page.evaluate(() => document.querySelector('#device-detail').getBoundingClientRect().top >=
          document.querySelector('.sticky-top').getBoundingClientRect().bottom));
        await button('Close details', page).click();
        assert.equal(await page.locator('#device-detail').isVisible(), false);
        assert.equal(await page.evaluate(() => document.activeElement.querySelector('h3').textContent), 'Entry switch');
        await button('View details: Entry switch · Ground floor · No room', page).click();
        await button('Manage switch controls', page).click();
        const swDialog = page.getByRole('dialog', { name: 'Switch controls: Entry switch' });
        await swDialog.getByRole('combobox', { name: 'Wiring role (optional)' }).selectOption('3-way');
        // Targets are grouped by location, starting with the switch's own.
        assert.deepEqual(await swDialog.locator('#switch-target-list legend').allTextContents(),
          ['Ground floor · No room', 'Upstairs · Landing']);
        const targetSearch = swDialog.getByRole('searchbox', { name: 'Search devices, rooms, or floors' });
        const hallTarget = swDialog.getByRole('checkbox', { name: 'Hall light · Upstairs · Landing · Light', exact: true });
        const wallTarget = swDialog.getByRole('checkbox', { name: 'West wall · Ground floor · No room · Outlet', exact: true });
        await targetSearch.fill('LANDING light');
        assert.equal(await wallTarget.isVisible(), false);
        await hallTarget.check();
        await swDialog.getByText('1 of 2 shown · 1 selected', { exact: true }).waitFor();
        // Searching elsewhere hides the checked device without dropping it, and Enter does not save.
        await targetSearch.fill('west');
        await swDialog.getByText('1 of 2 shown · 1 selected (1 hidden by search)', { exact: true }).waitFor();
        assert.equal(await hallTarget.isVisible(), false);
        await targetSearch.press('Enter');
        assert.equal(await swDialog.isVisible(), true);
        await wallTarget.check();
        await targetSearch.fill('nothing here');
        await swDialog.getByText('No devices match · 2 selected (2 hidden by search)', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await button('Save switch controls', page).click();
        await swDialog.waitFor({ state: 'hidden' });

        // Both targets were saved even though the search was hiding them.
        const details = page.locator('#device-detail');
        await details.getByRole('button', { name: 'View controlled device: Hall light · Upstairs · Landing', exact: true }).waitFor();
        await details.getByRole('button', { name: 'View controlled device: West wall · Ground floor · No room', exact: true }).waitFor();

        // Log several devices without leaving the editor; only the location carries over.
        const deviceEditor = page.getByRole('dialog', { name: 'Add device', exact: true });
        const another = button('Save & add another', page);
        const nameField = page.getByLabel('Name', { exact: true });
        await button('Add floor', page).click();
        assert.equal(await another.isVisible(), false);
        await button('Cancel', page).click();
        await button('Edit device: Hall light · Upstairs · Landing', page).click();
        assert.equal(await another.isVisible(), false);
        await button('Cancel', page).click();
        await button('Add device', page).click();
        await nameField.fill('Walk one');
        await floorField.selectOption({ label: 'Upstairs' });
        await roomField.selectOption({ label: 'Landing · Upstairs' });
        await combobox('Device type', page).selectOption('Light');
        await combobox('Breaker', page).selectOption({ label: '10 · Hall' });
        await another.tap();
        await deviceEditor.getByText('Saved Walk one · Upstairs · Landing. Add the next device.').waitFor();
        assert.equal(await nameField.inputValue(), '');
        assert.equal(await nameField.evaluate(node => node === document.activeElement), true);
        assert.deepEqual(await Promise.all([floorField, roomField, combobox('Device type', page),
          combobox('Breaker', page)].map(chosen)), ['Upstairs', 'Landing · Upstairs', 'Outlet', 'Unassigned']);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        assert.ok((await another.boundingBox()).height >= 44);
        // An empty name keeps the editor open without saving a record.
        await another.tap();
        assert.equal(await deviceEditor.isVisible(), true);
        // Enter still performs the plain save and closes the editor.
        await nameField.fill('Walk two');
        await page.keyboard.press('Enter');
        await deviceEditor.waitFor({ state: 'hidden' });
        // Verify one tested device without reopening its editor.
        const verifyDialog = page.getByRole('dialog', { name: 'Mark verified: Walk one', exact: true });
        assert.equal(await button('Mark verified: Walk two · Upstairs · Landing', page).count(), 0);
        await button('Mark verified: Walk one · Upstairs · Landing', page).tap();
        await verifyDialog.getByText('Walk one · Upstairs · Landing → Breaker 10 · Hall', { exact: true }).waitFor();
        await button('Cancel', page).click();
        // Filters start collapsed; the summary counts the ones that are narrowing the list.
        assert.equal(await combobox('Filter by confidence', page).isVisible(), false);
        assert.equal(await button('Clear filters', page).isVisible(), false);
        await filterSummary(page).tap();
        await combobox('Filter by confidence', page).selectOption('inferred');
        await page.getByText('Filters and sorting · 1 active', { exact: true }).waitFor();
        await button('Mark verified: Walk one · Upstairs · Landing', page).click();
        await verifyDialog.getByLabel('Evidence note (optional)').fill('Fictional walk check');
        await button('Mark verified', page).tap();
        await verifyDialog.waitFor({ state: 'hidden' });
        // The filter now hides the device, so focus lands on the filter.
        assert.equal(await page.evaluate(() => document.activeElement.id), 'filter-confidence');
        await button('Clear filters', page).tap();
        assert.equal(await page.evaluate(() => document.activeElement.id), 'search');
        assert.equal(await button('Clear filters', page).isVisible(), false);
        await page.getByText('Filters and sorting', { exact: true }).waitFor();
        await devices.getByText('Evidence: Fictional walk check', { exact: true }).waitFor();
        assert.equal(await button('Mark verified: Walk one · Upstairs · Landing', page).count(), 0);
        for (const [name, state] of [['Walk one', 'Verified'], ['Walk two', 'Unassigned']]) {
          const card = devices.locator('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
          await card.getByText(state, { exact: true }).waitFor();
          assert.match(await card.innerText(), /Upstairs[\s\S]*Landing/);
          await button('Delete device: ' + name + ' · Upstairs · Landing', page).click();
          await button('Delete device', page).click();
          await page.getByRole('dialog').waitFor({ state: 'hidden' });
        }
        // Filtering to the remembered floor keeps its room; another floor replaces the location.
        await combobox('Filter by floor', page).selectOption({ label: 'Upstairs' });
        await button('Add device', page).click();
        assert.deepEqual([await chosen(floorField), await chosen(roomField)], ['Upstairs', 'Landing · Upstairs']);
        await button('Cancel', page).click();
        await combobox('Filter by floor', page).selectOption({ label: 'Ground floor' });
        await combobox('Filter by floor', page).selectOption({ label: 'Any floor' });
        await button('Add device', page).click();
        assert.deepEqual([await chosen(floorField), await chosen(roomField)], ['Ground floor', 'No room']);
        await button('Cancel', page).click();

        // Exercise a real cross-floor batch, including an item hidden by filters.
        await button('Add device', page).click();
        await page.getByLabel('Name', { exact: true }).fill('Lower outlet');
        await submit(page);
        const check = name => page.getByRole('checkbox', { name: new RegExp('Select ' + name + ' · ') });
        assert.equal(await button('Review bulk assignment', page).isVisible(), false);
        await check('West wall').focus();
        await page.keyboard.press('Space');
        assert.equal(await button('Review bulk assignment', page).isVisible(), true);
        await check('Hall light').check();
        await check('Lower outlet').check();
        await button('Review bulk assignment', page).click();
        const bulk = page.getByRole('dialog', { name: 'Review bulk assignment' });
        const assign = bulk.getByRole('button', { name: 'Assign devices' });
        await bulk.getByText(/West wall.*Already assigned/).waitFor();
        assert.equal(await assign.isDisabled(), true);
        await page.keyboard.press('Escape');
        await bulk.waitFor({ state: 'hidden' });
        assert.equal(await check('West wall').isChecked(), true);
        await check('West wall').uncheck();
        await combobox('Filter by floor', page).selectOption({ label: 'Upstairs' });
        await page.getByText('2 selected · 1 hidden by filters').waitFor();
        await button('Review bulk assignment', page).click();
        await combobox('Destination breaker', page).selectOption({ label: '10 · Hall' });
        await bulk.getByText('Hall light · Upstairs · Landing', { exact: true }).waitFor();
        await bulk.getByText('Lower outlet · Ground floor · No room', { exact: true }).waitFor();
        await bulk.getByText('2 devices will be linked as inferred to 10 · Hall.').waitFor();
        await bulk.getByRole('button', { name: 'Cancel', exact: true }).click();
        await bulk.waitFor({ state: 'hidden' });
        await devices.locator('article').getByText('Unassigned', { exact: true }).waitFor();

        // A stale bulk preview cannot commit even a subset of the batch.
        await button('Review bulk assignment', page).click();
        await combobox('Destination breaker', page).selectOption({ label: '10 · Hall' });
        const bulkWriter = await context.newPage();
        await bulkWriter.goto(url);
        await button('Edit breaker: 2 · Study', bulkWriter).click();
        await bulkWriter.getByLabel('Existing panel label (optional)').fill('Concurrent bulk edit');
        await submit(bulkWriter);
        await assign.click();
        await bulk.getByText(/Not saved.*another tab/).waitFor();
        assert.equal(await combobox('Destination breaker', page).isDisabled(), true);
        await bulkWriter.close();
        await page.reload();
        await button('Edit device: Lower outlet · Ground floor · No room', page).waitFor();
        assert.equal(await devices.locator('article').getByText('Unassigned', { exact: true }).count(), 3);
        await check('Hall light').check();
        await check('Lower outlet').check();
        await button('Review bulk assignment', page).click();
        await combobox('Destination breaker', page).selectOption({ label: '10 · Hall' });
        await assign.focus();
        await page.keyboard.press('Enter');
        await bulk.waitFor({ state: 'hidden' });
        assert.equal(await page.evaluate(() => document.activeElement.id), 'filter-summary');
        await page.reload();
        await button('Hall light · Upstairs · Landing · Inferred', page).waitFor();
        await button('Lower outlet · Ground floor · No room · Inferred', page).waitFor();

        // Verify cross-tab stale edit guard once.
        const stale = await context.newPage();
        await stale.goto(url);
        await button('Edit breaker: 2 · Study', stale).click();
        await button('Edit breaker: 2 · Study', page).click();
        await page.getByLabel('Panel positions (one per line)').fill('2\n4');
        await page.getByLabel('Rating in amps (optional)').fill('15');
        assert.equal(await stale.locator('#stale-banner').isVisible(), false);
        await submit(page);
        // The other tab learns immediately; the saving tab does not warn itself.
        await stale.getByText(/Workspace updated in another tab/).waitFor();
        assert.equal(await page.locator('#stale-banner').isVisible(), false);
        await button('Save', stale).click();
        await stale.getByText(/Not saved.*another tab/).waitFor();
        await button('Cancel', stale).click();
        await button('View details: Hall light · Upstairs · Landing', stale).click();
        await button('Mark selected device verified…', stale).click();
        await button('Mark verified', stale).click();
        await stale.locator('#verify-error').getByText(/Not saved.*another tab/).waitFor();
        assert.equal(await button('Mark verified', stale).isDisabled(), true);
        await stale.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
        await button('Reload latest data', stale).click();
        await button('Edit breaker: 2, 4 · Study', stale).waitFor();
        assert.equal(await stale.locator('#stale-banner').isVisible(), false);
        await stale.close();

        // Author an empty observation and a linked footprint in the touch-width UI.
        // A suggested label may move to the fallback, but an explicit claim blocks save.
        const panelEditTrigger = button('Edit panel positions', page);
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
        await page.reload();
        await button('Show panel layout', page).click();
        const authoredLayout = page.getByRole('region', { name: 'Panel layout', exact: true });
        await authoredLayout.getByText('Slot 2 · Recorded empty', { exact: true }).waitFor();
        await authoredLayout.getByRole('button', { name: /^Linked slots 1 and 3/ }).waitFor();

        // The linked pair is one block, and its differing labels are pointed out.
        const linkedPair = authoredLayout.getByRole('button', { name: /^Linked slots 1 and 3/ });
        assert.equal(await linkedPair.count(), 1);
        assert.equal(await linkedPair.evaluate(node => node.closest('td').rowSpan), 2);
        await linkedPair.getByText('Entered labels differ: 2, 4').waitFor();

        // Canceling returns focus to the button that opened the editor.
        await button('Confirm position… Slot 10: 10 · Hall', authoredLayout).focus();
        await page.keyboard.press('Enter');
        await panelEdit.waitFor();
        await page.keyboard.press('Escape');
        await panelEdit.waitFor({ state: 'hidden' });
        await page.waitForTimeout(50); // The close event runs after the dialog hides.
        assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Confirm position…');

        // Confirming a label suggestion opens the editor ready to save, and focus returns to the slot.
        await button('Confirm position… Slot 10: 10 · Hall', authoredLayout).tap();
        await panelEdit.getByText('Record slot 10 for 10 · Hall.', { exact: true }).waitFor();
        await panelSave.tap();
        await panelEdit.waitFor({ state: 'hidden' });
        await authoredLayout.getByText('Slot 10 · Recorded position', { exact: true }).waitFor();
        await page.waitForFunction(() => document.activeElement.closest('td')?.dataset.slots === '10');

        // An empty slot opens ready to clear its mark; a blank one can take a new breaker.
        await authoredLayout.getByRole('button', { name: /^Slot 2 · Recorded empty/ }).tap();
        await panelEdit.getByText('Slot 2 will no longer be marked empty.', { exact: true }).waitFor();
        await panelChange.selectOption('breaker');
        assert.equal(await panelEdit.locator('#panel-position-add').isVisible(), false);
        await panelEdit.getByRole('button', { name: 'Cancel' }).tap();
        await panelEdit.waitFor({ state: 'hidden' });
        await authoredLayout.getByRole('button', { name: /^Slot 9 · No record/ }).tap();
        // Choosing a breaker that is already placed says which slots it leaves.
        const targetBreaker = panelEdit.getByRole('combobox', { name: 'Breaker', exact: true });
        await targetBreaker.selectOption({ label: '2, 4 · Study' });
        await panelEdit.getByText('Slots 1, 3 will no longer be linked to this breaker.', { exact: true }).waitFor();
        await targetBreaker.selectOption('');
        await button('Add a new breaker at slot 9…', panelEdit).tap();
        const newBreaker = page.getByRole('dialog', { name: 'Add breaker', exact: true });
        await newBreaker.waitFor();
        assert.equal(await panelEdit.isVisible(), false);
        assert.equal(await page.getByLabel('Panel positions (one per line)').inputValue(), '9');
        await page.getByLabel('Name', { exact: true }).fill('Attic fan');
        await submit(page);
        await authoredLayout.getByRole('button', { name: /^Slot 9 · Suggested by label/ }).waitFor();
        assert.equal(await page.evaluate(() => document.activeElement.closest('td')?.dataset.slots), '9');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await button('Delete breaker: 9 · Attic fan', page).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Delete breaker', exact: true }).click();
        await page.getByRole('dialog').waitFor({ state: 'hidden' });

        // Delete breaker unassigns device without deleting it.
        await button('Delete breaker: 10 · Hall', page).click();
        const delBreaker = page.getByRole('dialog', { name: 'Delete breaker?' });
        await delBreaker.getByText('Hall light · Upstairs · Landing · Inferred').waitFor();
        await delBreaker.getByText('Lower outlet · Ground floor · No room · Inferred').waitFor();
        await page.keyboard.press('Escape');
        await delBreaker.waitFor({ state: 'hidden' });
        await button('Delete breaker: 10 · Hall', page).click();
        await page.evaluate(() => {
          Object.defineProperty(window, 'indexedDB', { configurable: true, get() { throw new Error('Storage denied'); } });
        });
        await delBreaker.getByRole('button', { name: 'Delete breaker', exact: true }).click();
        await delBreaker.getByText(/Not saved.*No changes were applied/).waitFor();
        await page.reload();
        await button('Hall light · Upstairs · Landing · Inferred', page).waitFor();
        await button('Lower outlet · Ground floor · No room · Inferred', page).waitFor();
        await button('Delete breaker: 10 · Hall', page).click();
        await delBreaker.getByRole('button', { name: 'Delete breaker', exact: true }).click();
        await delBreaker.waitFor({ state: 'hidden' });
        await page.reload();
        await button('Edit device: Hall light · Upstairs · Landing', page).waitFor();
        await button('Edit device: Lower outlet · Ground floor · No room', page).waitFor();
        assert.equal(await devices.locator('article').getByText('Unassigned', { exact: true }).count(), 3);
        assert.equal(await button('Delete breaker: 10 · Hall', page).count(), 0);

        // Delete non-switch device cleans incoming switch link.
        await button('Delete device: West wall · Ground floor · No room', page).click();
        const delDevice = page.getByRole('dialog', { name: 'Delete device?' });
        await delDevice.getByText('Switch link removed: Entry switch · Ground floor · No room', { exact: true }).waitFor();
        await delDevice.getByRole('button', { name: 'Delete device', exact: true }).click();
        await delDevice.waitFor({ state: 'hidden' });
        assert.equal(await button('Edit device: West wall · Ground floor · No room', page).count(), 0);
        await button('View details: Entry switch · Ground floor · No room', page).click();
        assert.equal(await page.locator('#device-detail').getByText('West wall').count(), 0);

        // Configure panel room, verify room & floor delete guards, then unassign and delete both.
        await button('Configure main panel', page).click();
        const panelCfg = page.getByRole('dialog', { name: 'Configure main panel', exact: true });
        await panelCfg.getByRole('combobox', { name: 'Panel room' }).selectOption({ label: 'Landing · Upstairs' });
        await panelCfg.getByRole('button', { name: 'Save panel settings' }).click();
        await panelCfg.waitFor({ state: 'hidden' });

        await page.locator('#house-floors').getByRole('button', { name: /^Upstairs/ }).click();
        await button('Delete room: Landing on Upstairs', page).click();
        const delRoom = page.getByRole('dialog', { name: 'Delete room?' });
        await delRoom.getByText(/main panel is assigned to this room/).waitFor();
        assert.equal(await delRoom.getByRole('button', { name: 'Delete room', exact: true }).isDisabled(), true);
        await page.keyboard.press('Escape');
        await delRoom.waitFor({ state: 'hidden' });

        await button('Delete floor: Upstairs', page).click();
        const delFloor = page.getByRole('dialog', { name: 'Delete floor?' });
        await delFloor.getByText(/main panel is assigned to Landing/).waitFor();
        assert.equal(await delFloor.getByRole('button', { name: 'Delete floor', exact: true }).isDisabled(), true);
        await page.keyboard.press('Escape');
        await delFloor.waitFor({ state: 'hidden' });

        await button('Configure main panel', page).click();
        await panelCfg.getByRole('combobox', { name: 'Panel room' }).selectOption('');
        await panelCfg.getByRole('button', { name: 'Save panel settings' }).click();
        await panelCfg.waitFor({ state: 'hidden' });

        await button('Delete room: Landing on Upstairs', page).click();
        await delRoom.getByRole('button', { name: 'Delete room', exact: true }).click();
        await delRoom.waitFor({ state: 'hidden' });
        await hallCard.getByText('Light · Upstairs · No room', { exact: true }).waitFor();

        await button('Delete floor: Upstairs', page).click();
        await delFloor.getByText('Switch link updated: Entry switch · Ground floor · No room', { exact: true }).waitFor();
        await delFloor.getByRole('button', { name: 'Delete floor', exact: true }).click();
        await delFloor.waitFor({ state: 'hidden' });
        await page.reload();
        await button('Delete floor: Ground floor', page).waitFor();
        assert.equal(await button('Delete floor: Upstairs', page).count(), 0);
        assert.equal(await button('Delete floor: Ground floor', page).isDisabled(), true);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

        // Storage denied write keeps draft intact; storage denied startup disables editing.
        await page.evaluate(() => {
          Object.defineProperty(window, 'indexedDB', { configurable: true, get() { throw new Error('Storage denied'); } });
        });
        await button('Edit device: Entry switch · Ground floor · No room', page).click();
        await page.getByLabel('Name', { exact: true }).fill('Unsaved draft');
        await button('Save', page).click();
        await page.getByText(/Not saved.*storage/).waitFor();
        await page.addInitScript(() => {
          Object.defineProperty(window, 'indexedDB', { get() { throw new Error('Storage denied'); } });
        });
        await page.reload();
        await page.getByText(/Cannot open local data/).waitFor();
        assert.equal(await button('Add device', page).isDisabled(), true);
      } finally {
        await context.close();
      }
    }),

    // 2. Floor-plan images (EXIF rotation, metadata strip, remove plan),
    // pins (place, zoom/pan/resize invariance, clear pin), and room sketch touch resize.
    runPhase('images, pins, and room sketch touch resize', async () => {
      const context = await observedContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
      try {
        const page = await context.newPage();
        await seedSnapshot(page, {
          schemaVersion: 2,
          revision: 'map-r',
          floors: [{ id: 'ground', name: 'Ground floor' }, { id: 'sketch-f', name: 'Sketch floor' }],
          rooms: [],
          breakers: [{ id: 'b1', panelId: 'main', positions: ['2', '4'], name: 'Study', panelLabel: null, amps: 15, poles: 2 }],
          points: [
            { id: 'p1', floorId: 'ground', roomId: null, name: 'West wall', kind: 'Outlet',
              assignment: { breakerId: 'b1', confidence: 'inferred', evidence: null } },
            { id: 'p2', floorId: 'sketch-f', roomId: null, name: 'Sketch outlet', kind: 'Outlet',
              assignment: { breakerId: 'b1', confidence: 'verified', evidence: 'Checked' } },
          ],
        }, 6);
        await page.getByText('2 of 2 devices').waitFor();

        // The app's own buttons open the pickers; the native inputs stay hidden.
        for (const id of ['#plan-file', '#backup-file']) assert.equal(await page.locator(id).isVisible(), false);
        // Row actions show a short label but keep the device in the accessible name.
        assert.equal(await button('View details: West wall · Ground floor · No room', page).innerText(), 'View details');
        assert.equal(await button('Edit record: West wall · Ground floor · No room', page).innerText(), 'Edit record');

        // Upload PNG, verify object URL revocation, then replace with EXIF-rotated JPEG.
        await page.evaluate(() => {
          window.revokedPlans = [];
          const revoke = URL.revokeObjectURL.bind(URL);
          URL.revokeObjectURL = value => { window.revokedPlans.push(value); revoke(value); };
        });
        const chooseImage = (buffer, name) => page.locator('#plan-file')
          .setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
        const viewPlan = page.locator('#plan-preview');
        const shownPlan = page.getByRole('img', { name: 'Floor plan for Ground floor' });

        await chooseImage(png, 'fictional.png');
        const draftImg = viewPlan.getByRole('img', { name: 'Candidate floor-plan image' });
        await viewPlan.getByRole('heading', { name: 'Add floor plan: Ground floor' }).waitFor();
        const previewUrl = await draftImg.getAttribute('src');
        await viewPlan.getByRole('button', { name: 'Save floor plan' }).click();
        await viewPlan.waitFor({ state: 'hidden' });
        await page.waitForFunction(value => window.revokedPlans.includes(value), previewUrl);

        // Place pin via keyboard, then verify EXIF-rotated replacement keeps coordinates and strips EXIF.
        await button('Place pin: West wall · Ground floor · No room', page).focus();
        await page.keyboard.press('Enter');
        const xField = page.getByRole('spinbutton', { name: 'From left (%)' });
        const yField = page.getByRole('spinbutton', { name: 'From top (%)' });
        await xField.fill('30');
        await yField.fill('24');
        // The editor and the map are on screen together, so a tap can be previewed and saved in place.
        assert.ok(await page.evaluate(() => {
          const top = document.querySelector('.sticky-top').getBoundingClientRect().bottom;
          const editor = document.querySelector('#placement-editor').getBoundingClientRect();
          const map = document.querySelector('#map-viewport').getBoundingClientRect();
          return editor.top >= top && map.top >= editor.bottom && map.top < innerHeight;
        }), 'The pin editor opens directly above the visible map.');
        await button('Save pin location', page).click();
        const westPin = button('West wall · Ground floor · No room pin · Outlet · Inferred', page);
        await westPin.waitFor();
        // Saving returns to the new pin, which is selected and so shows its name.
        await page.waitForFunction(() => document.activeElement.classList.contains('map-pin'));
        const pinName = westPin.locator('.pin-name');
        assert.equal(await pinName.isVisible(), true);
        await button('Clear map selection', page).click();
        await page.mouse.move(1, 1);
        assert.equal(await pinName.isVisible(), false);
        await page.getByRole('checkbox', { name: 'Show device names on the map' }).check();
        assert.equal(await pinName.isVisible(), true);

        const replacePlan = viewPlan.getByRole('button', { name: 'Replace floor plan' });
        const assertOriginalPlan = async () => {
          await westPin.waitFor();
          assert.deepEqual(await shownPlan.evaluate(async img => {
            await img.decode(); return [img.naturalWidth, img.naturalHeight];
          }), [96, 60]);
          assert.deepEqual(await westPin.evaluate(pin => [pin.style.left, pin.style.top]), ['30%', '24%']);
        };
        await chooseImage(rotated, 'rotated.jpg');
        await viewPlan.getByText('Current · 96 × 60 px').waitFor();
        await viewPlan.getByText('New · 48 × 80 px').waitFor();
        assert.equal(await replacePlan.isDisabled(), true);
        await page.keyboard.press('Escape');
        await viewPlan.waitFor({ state: 'hidden' });
        await assertOriginalPlan();

        await chooseImage(rotated, 'rotated.jpg');
        await viewPlan.getByRole('radio', { name: /Keep placements/ }).check();
        const imageWriter = await context.newPage();
        await imageWriter.goto(url);
        await button('Edit breaker: 2, 4 · Study', imageWriter).click();
        await imageWriter.getByLabel('Existing panel label (optional)').fill('Concurrent plan edit');
        await submit(imageWriter);
        await replacePlan.click();
        await viewPlan.getByText(/Not saved.*changed in another tab/).waitFor();
        assert.equal(await replacePlan.isDisabled(), true);
        await imageWriter.close();
        await page.reload();
        await assertOriginalPlan();
        await page.getByText('Panel label: Concurrent plan edit').waitFor();

        await chooseImage(rotated, 'rotated.jpg');
        await viewPlan.getByRole('radio', { name: /Clear placements/ }).check();
        await page.evaluate(() => {
          Object.defineProperty(window, 'indexedDB', { get() { throw new Error('Storage denied'); } });
        });
        await replacePlan.click();
        await viewPlan.getByText(/Not saved.*current floor plan and directory are unchanged/).waitFor();
        await page.reload();
        await assertOriginalPlan();

        await chooseImage(rotated, 'rotated.jpg');
        await viewPlan.getByRole('radio', { name: /Keep placements/ }).check();
        await replacePlan.click();
        await viewPlan.waitFor({ state: 'hidden' });
        await page.reload();
        await westPin.waitFor();
        assert.deepEqual(
          await shownPlan.evaluate(async img => { await img.decode(); return [img.naturalWidth, img.naturalHeight]; }),
          [48, 80],
        );
        const stored = await page.evaluate(() => new Promise((resolve, reject) => {
          const req = indexedDB.open('breaker-guru');
          req.onsuccess = () => {
            const db = req.result;
            const get = db.transaction('workspaces').objectStore('workspaces').get('sample');
            get.onsuccess = async () => {
              db.close();
              const blob = get.result.floors.find(f => f.id === 'ground').plan.blob;
              resolve({ bytes: [...new Uint8Array(await blob.arrayBuffer())], type: blob.type });
            };
            get.onerror = () => reject(get.error);
          };
          req.onerror = () => reject(req.error);
        }));
        assert.equal(stored.type, 'image/jpeg');
        assert.equal(Buffer.from(stored.bytes).includes(Buffer.from('Exif\u0000\u0000')), false);

        // Zoom, keyboard pan, and viewport resize preserve normalized pin coordinates.
        const actualPlacement = () => westPin.evaluate(pin => {
          const m = pin.getBoundingClientRect();
          const img = document.querySelector('#saved-plan').getBoundingClientRect();
          return [Math.round((m.left + m.width / 2 - img.left) / img.width * 100),
            Math.round((m.top + m.height / 2 - img.top) / img.height * 100)];
        });
        await button('Zoom in', page).tap();
        const map = page.getByRole('region', { name: 'Scrollable floor-plan map' });
        await map.evaluate(el => { el.scrollLeft = 0; });
        await map.focus();
        await page.keyboard.press('ArrowRight');
        assert.ok(await map.evaluate(el => el.scrollLeft > 0));
        assert.deepEqual(await actualPlacement(), [30, 24]);
        await page.setViewportSize({ width: 520, height: 740 });
        assert.deepEqual(await actualPlacement(), [30, 24]);
        await page.setViewportSize({ width: 360, height: 740 });

        // Ctrl+wheel zooms one step per notch, a mouse drag pans, and neither moves the pin.
        await map.scrollIntoViewIfNeeded();
        const mapBox = await map.boundingBox();
        const middle = { x: mapBox.x + mapBox.width / 2, y: mapBox.y + mapBox.height / 2 };
        await map.evaluate(el => el.scrollTo(0, 0));
        const onStage = () => page.locator('#map-stage').evaluate((stage, { x, y }) => {
          const box = stage.getBoundingClientRect();
          return [(x - box.left) / box.width, (y - box.top) / box.height];
        }, middle);
        const pointedAt = await onStage();
        await page.mouse.move(middle.x, middle.y);
        await page.keyboard.down('Control');
        await page.mouse.wheel(0, -100);
        await page.locator('#zoom-level').getByText('200%').waitFor();
        await page.keyboard.up('Control');
        const pannedFrom = await map.evaluate(el => el.scrollLeft);
        const zoomedAt = await onStage();
        // Only the horizontal axis overflows with this small fixture, so only it can follow.
        assert.ok(Math.abs(zoomedAt[0] - pointedAt[0]) < 0.01, 'Zooming keeps the point under the cursor.');
        await page.mouse.down();
        await page.mouse.move(middle.x - 40, middle.y - 30, { steps: 4 });
        await page.mouse.up();
        const pannedTo = await map.evaluate(el => el.scrollLeft);
        assert.ok(Math.abs(pannedTo - pannedFrom - 40) <= 1,
          'The image follows the drag.');
        assert.deepEqual(await actualPlacement(), [30, 24]);

        // Explicitly clear placements via replacement, not via image removal.
        await chooseImage(png, 'replacement.png');
        await viewPlan.getByRole('radio', { name: /Clear placements/ }).check();
        await replacePlan.click();
        await viewPlan.waitFor({ state: 'hidden' });
        await page.reload();
        await button('Place pin: West wall · Ground floor · No room', page).waitFor();
        assert.equal(await westPin.count(), 0);
        assert.deepEqual(await shownPlan.evaluate(async img => {
          await img.decode(); return [img.naturalWidth, img.naturalHeight];
        }), [96, 60]);
        await page.getByText('2 of 2 devices').waitFor();
        await button('Place pin: West wall · Ground floor · No room', page).click();
        await xField.fill('30');
        await yField.fill('24');
        await button('Save pin location', page).click();
        await westPin.waitFor();

        // Remove floor-plan image with preview; keeps device record and clears pin.
        await button('Remove floor-plan image', page).click();
        const rmPlan = page.getByRole('dialog', { name: 'Remove floor-plan image?' });
        await rmPlan.getByText('Pin cleared: West wall · Ground floor · No room', { exact: true }).waitFor();
        await rmPlan.getByRole('button', { name: 'Remove floor-plan image', exact: true }).click();
        await rmPlan.waitFor({ state: 'hidden' });
        assert.equal(await button('Remove floor-plan image', page).isVisible(), false);
        await button('Edit device: West wall · Ground floor · No room', page).waitFor();

        // Blank room sketch: place pin, draw & touch-resize corner with scroll cancellation,
        // then clear pin and remove empty sketch.
        await combobox('View floor plan', page).selectOption({ label: 'Sketch floor' });
        await button('Start blank room sketch', page).tap();
        await button('Place pin: Sketch outlet · Sketch floor · No room', page).click();
        await xField.fill('45');
        await yField.fill('72');
        await button('Save pin location', page).click();
        await button('Sketch outlet · Sketch floor · No room pin · Outlet · Verified', page).waitFor();

        const roomEditor = page.getByRole('dialog', { name: 'Edit room sketch: Sketch floor' });
        await button('Edit room sketch', page).tap();
        await roomEditor.getByRole('textbox', { name: 'Room name' }).fill('Workshop');
        await roomEditor.getByRole('spinbutton', { name: 'Left', exact: true }).fill('310');
        await roomEditor.getByRole('spinbutton', { name: 'Top', exact: true }).fill('130');
        await roomEditor.getByRole('spinbutton', { name: 'Width', exact: true }).fill('375');
        const sketchPreview = roomEditor.locator('#room-sketch-preview');
        await sketchPreview.evaluate(el => el.scrollIntoView({ block: 'center' }));
        const lowerRight = roomEditor.locator('[data-room-corner="bottom-right"]');
        const drawing = async () => Promise.all(['Left', 'Top', 'Width', 'Height'].map(async n =>
          Number(await roomEditor.getByRole('spinbutton', { name: n, exact: true }).inputValue())));

        // Cancellation is distinct from a successful resize; verify both mouse Escape
        // and native pointer cancellation actually roll back a changed draft.
        const cornerPoint = async () => {
          const target = await lowerRight.boundingBox();
          return { x: target.x + 18, y: target.y + 18 };
        };
        const initialDrawing = await drawing();
        // The existing device pin is shown for reference.
        assert.equal(await sketchPreview.locator('.sketch-preview-pin').count(), 1);

        // Dragging the room moves it without resizing: snapped by default, exact when turned off.
        const body = await roomEditor.locator('#room-sketch-draft').boundingBox();
        const grab = { x: body.x + body.width / 2, y: body.y + body.height / 2 };
        const dragRoom = async (dx, dy) => {
          await page.mouse.move(grab.x, grab.y);
          await page.mouse.down();
          await page.mouse.move(grab.x + dx, grab.y + dy, { steps: 3 });
        };
        await dragRoom(2, 0);
        await page.mouse.up();
        assert.deepEqual(await drawing(), initialDrawing, 'An unsteady tap does not move the room.');
        await dragRoom(20, 15);
        const snapped = await drawing();
        assert.ok(snapped[0] > initialDrawing[0] && snapped[1] > initialDrawing[1]);
        assert.deepEqual([snapped[0] % 25, snapped[1] % 25], [0, 0]);
        assert.deepEqual(snapped.slice(2), initialDrawing.slice(2));
        await page.keyboard.press('Escape');
        await page.mouse.up();
        assert.deepEqual(await drawing(), initialDrawing, 'Escape restores a moved room.');
        await roomEditor.getByRole('checkbox', { name: 'Snap to the grid while dragging' }).uncheck();
        await sketchPreview.evaluate(el => el.scrollIntoView({ block: 'center' }));
        const bodyAgain = await roomEditor.locator('#room-sketch-draft').boundingBox();
        grab.x = bodyAgain.x + bodyAgain.width / 2;
        grab.y = bodyAgain.y + bodyAgain.height / 2;
        await dragRoom(20, 0);
        await page.mouse.up();
        const exact = await drawing();
        const unitsPerPixel = 1000 / (await sketchPreview.boundingBox()).width;
        assert.ok(Math.abs(exact[0] - initialDrawing[0] - 20 * unitsPerPixel) <= 1);
        assert.deepEqual(exact.slice(1), initialDrawing.slice(1));
        await roomEditor.getByRole('spinbutton', { name: 'Left', exact: true }).fill(String(initialDrawing[0]));
        await roomEditor.getByRole('checkbox', { name: 'Snap to the grid while dragging' }).check();
        await sketchPreview.evaluate(el => el.scrollIntoView({ block: 'center' }));

        const escapePoint = await cornerPoint();
        await page.mouse.move(escapePoint.x, escapePoint.y);
        await page.mouse.down();
        await page.mouse.move(escapePoint.x - 30, escapePoint.y - 25);
        assert.ok((await drawing())[2] < initialDrawing[2]);
        await page.keyboard.press('Escape');
        await page.mouse.up();
        assert.deepEqual(await drawing(), initialDrawing, 'Escape restores the draft without closing it.');
        const touch = await context.newCDPSession(page);
        const sendTouch = (type, pt) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: pt ? [pt] : [] });
        const contact = await cornerPoint();
        await sendTouch('touchStart', contact);
        await sendTouch('touchMove', { x: contact.x - 30, y: contact.y - 25 });
        assert.ok((await drawing())[2] < initialDrawing[2]);
        await sendTouch('touchCancel');
        assert.deepEqual(await drawing(), initialDrawing, 'Pointer cancellation restores the draft.');

        // Verify native touch gesture cancellation on corner handle + vertical resize without scrolling.
        await roomEditor.evaluate(dialog => {
          dialog.dataset.cancelledCornerTouches = '';
          for (const type of ['touchstart', 'touchmove']) dialog.addEventListener(type, event => {
            if (event.isTrusted && event.defaultPrevented && event.target.closest('[data-room-corner]')) {
              dialog.dataset.cancelledCornerTouches += type + ' ';
            }
          }, { once: true, passive: true });
        });
        const startPt = await cornerPoint();
        const beforeScroll = await roomEditor.evaluate(d => [window.scrollY, d.scrollTop]);
        const beforeDraw = await drawing();
        await sendTouch('touchStart', startPt);
        for (const dy of [15, 30, 45]) await sendTouch('touchMove', { x: startPt.x, y: startPt.y - dy });
        await sendTouch('touchEnd');
        assert.equal(await roomEditor.getAttribute('data-cancelled-corner-touches'), 'touchstart touchmove ');
        const resized = await drawing();
        assert.ok(resized[3] < beforeDraw[3]);
        assert.deepEqual(await roomEditor.evaluate(d => [window.scrollY, d.scrollTop]), beforeScroll);

        // On touch, the grip moves the room.
        const gripBox = await roomEditor.locator('[data-room-move]').boundingBox();
        const gripPoint = { x: gripBox.x + 22, y: gripBox.y + 22 };
        await sendTouch('touchStart', gripPoint);
        for (const dx of [10, 20, 30]) await sendTouch('touchMove', { x: gripPoint.x - dx, y: gripPoint.y });
        await sendTouch('touchEnd');
        const gripped = await drawing();
        assert.ok(gripped[0] < resized[0]);
        assert.deepEqual(gripped.slice(1), resized.slice(1));
        await roomEditor.getByRole('spinbutton', { name: 'Left', exact: true }).fill(String(resized[0]));
        await sketchPreview.evaluate(el => el.scrollIntoView({ block: 'center' }));

        // Even on the smallest room, the grip and every corner can be touched.
        const size = async (w, h) => {
          await roomEditor.getByRole('spinbutton', { name: 'Width', exact: true }).fill(String(w));
          await roomEditor.getByRole('spinbutton', { name: 'Height', exact: true }).fill(String(h));
          await sketchPreview.evaluate(el => el.scrollIntoView({ block: 'center' }));
        };
        await size(40, 40);
        const reach = await roomEditor.locator('#room-sketch-draft').evaluate(room => {
          const box = room.getBoundingClientRect();
          const at = (dx, dy) => {
            const node = document.elementFromPoint(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy);
            return node?.dataset.roomCorner ?? ('roomMove' in (node?.dataset ?? {}) ? 'grip' : node?.id);
          };
          return [at(0, 0), at(12, 12), at(-28, -28), at(28, -28), at(-28, 28), at(28, 28)];
        });
        assert.deepEqual(reach, ['grip', 'grip', 'top-left', 'top-right', 'bottom-left', 'bottom-right']);
        await size(resized[2], resized[3]);

        // A swipe over the room scrolls the dialog without moving the room.
        const roomBox = await roomEditor.locator('#room-sketch-draft').boundingBox();
        const onRoom = { x: roomBox.x + 14, y: roomBox.y + roomBox.height / 2 };
        assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, onRoom), 'room-sketch-draft');
        const roomScroll = await roomEditor.evaluate(d => d.scrollTop);
        await sendTouch('touchStart', onRoom);
        for (const dy of [15, 30, 60]) await sendTouch('touchMove', { x: onRoom.x, y: onRoom.y + dy });
        await sendTouch('touchEnd');
        await page.waitForFunction(top => document.getElementById('room-sketch-editor').scrollTop < top, roomScroll);
        assert.deepEqual(await drawing(), resized, 'Swiping over the room does not move it.');

        // An ordinary swipe away from the corner must still scroll the dialog
        // and must not change any field of the resized rectangle.
        const board = await sketchPreview.boundingBox();
        const outside = { x: board.x + 10, y: board.y + 80 };
        assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, outside), 'room-sketch-preview');
        const scrollBefore = await roomEditor.evaluate(d => ({ top: d.scrollTop, max: d.scrollHeight - d.clientHeight }));
        assert.ok(scrollBefore.max > 0);
        const direction = scrollBefore.top > 0 ? 1 : -1;
        await sendTouch('touchStart', outside);
        for (const dy of [15, 30, 60]) await sendTouch('touchMove', { x: outside.x, y: outside.y + direction * dy });
        await sendTouch('touchEnd');
        await touch.detach();
        await page.waitForFunction(({ top, direction }) => {
          const current = document.getElementById('room-sketch-editor').scrollTop;
          return direction > 0 ? current < top : current > top;
        }, { top: scrollBefore.top, direction });
        assert.deepEqual(await drawing(), resized, 'An ordinary swipe scrolls without changing the draft.');
        await roomEditor.getByRole('button', { name: 'Save rectangle' }).click();
        await roomEditor.waitFor({ state: 'hidden' });

        // Give the floor a real scale. Existing rooms keep their place and get estimates.
        const scaleDialog = page.getByRole('dialog', { name: 'Floor scale: Sketch floor' });
        const rooms = page.locator('#sketch-room-list li');
        const shape = () => page.locator('#saved-sketch .sketch-room').first().evaluate(el => el.getAttribute('style'));
        const unscaledShape = await shape();
        await button('Set floor scale', page).click();
        const across = scaleDialog.getByRole('textbox', { name: 'Real width across all drawn rooms' });
        await across.fill('wide');
        await scaleDialog.getByText('Enter a length such as 40 ft, 40 ft 6 in or 12.5 m.').waitFor();
        assert.equal(await button('Save floor scale', scaleDialog).isDisabled(), true);
        await across.fill('15 ft');
        await scaleDialog.getByText(/Nothing moves\./).waitFor();
        await button('Save floor scale', scaleDialog).click();
        await rooms.getByText('about 15 ft × about').waitFor();
        assert.equal(await shape(), unscaledShape);

        // Typed dimensions are kept exactly, and dragging a corner updates them.
        await button('Edit rectangle: Workshop', page).click();
        const realField = name => roomEditor.getByRole('textbox', { name, exact: true });
        assert.equal(await roomEditor.getByRole('spinbutton').count(), 0);
        await realField('Width').fill('12 ft 6.5 in');
        await realField('Length').fill('3 m');
        await roomEditor.getByText('Preview: 12 ft 6.5 in × 9 ft 10.11 in.').waitFor();
        await sketchPreview.evaluate(el => el.scrollIntoView({ block: 'center' }));
        const corner = await cornerPoint();
        await page.mouse.move(corner.x, corner.y);
        await page.mouse.down();
        await page.mouse.move(corner.x - 40, corner.y, { steps: 3 });
        const dragged = await realField('Width').inputValue();
        assert.match(dragged, /^\d+ ft( \d+ in)?$/);
        assert.notEqual(dragged, '12 ft 6.5 in');
        assert.equal(await realField('Length').inputValue(), '9 ft 10.11 in');
        await page.keyboard.press('Escape');
        await page.mouse.up();
        assert.equal(await realField('Width').inputValue(), '12 ft 6.5 in', 'Escape restores the exact dimension.');

        // A room that does not fit offers to zoom the whole floor out, pins included.
        const pinLeft = () => page.locator('.map-pin').first().evaluate(el => parseFloat(el.style.left));
        const pinBefore = await pinLeft();
        await realField('Width').fill('60 ft');
        assert.equal(await button('Save rectangle', roomEditor).isDisabled(), true);
        await roomEditor.getByRole('button', { name: /^Zoom out to \d+ ft wide$/ }).click();
        await roomEditor.getByText(/Preview: 60 ft × 9 ft 10\.11 in\. Saving also redraws/).waitFor();
        assert.equal(await pinLeft(), pinBefore, 'Nothing is redrawn before saving.');
        await button('Save rectangle', roomEditor).click();
        await roomEditor.waitFor({ state: 'hidden' });
        assert.ok(await pinLeft() < pinBefore);
        await page.reload();
        await combobox('View floor plan', page).selectOption({ label: 'Sketch floor' });
        await rooms.getByText('60 ft × 9 ft 10.11 in').waitFor();
        // A room that exactly reaches the border fits, even when its edges round up.
        await button('Change floor scale', page).click();
        await scaleDialog.getByRole('textbox', { name: 'Real width of the drawing area' }).fill('100 m');
        await button('Save floor scale', scaleDialog).click();
        await scaleDialog.waitFor({ state: 'hidden' });
        await button('Edit rectangle: Workshop', page).click();
        await realField('From left').fill('50.05 m');
        await realField('Width').fill('49.95 m');
        await roomEditor.getByText('Preview: 163 ft', { exact: false }).waitFor();
        assert.equal(await button('Save rectangle', roomEditor).isEnabled(), true);
        await button('Cancel', roomEditor).click();
        await button('Change floor scale', page).click();
        await button('Remove scale…', scaleDialog).click();
        await scaleDialog.getByText(/deletes the recorded dimensions of 1 room\./).waitFor();
        await button('Remove scale', scaleDialog).click();
        await button('Set floor scale', page).waitFor();

        // Clear individual pin, remove rectangle, and verify empty sketch can now be removed.
        await button('Move pin: Sketch outlet · Sketch floor · No room', page).click();
        await button('Clear pin…', page).click();
        await button('Clear pin', page).click();
        await button('Place pin: Sketch outlet · Sketch floor · No room', page).waitFor();
        await button('Edit rectangle: Workshop', page).click();
        await roomEditor.getByRole('button', { name: 'Remove rectangle…' }).click();
        await roomEditor.getByRole('button', { name: 'Remove rectangle' }).click();
        await roomEditor.waitFor({ state: 'hidden' });
        await button('Remove empty room sketch', page).click();
        await button('Start blank room sketch', page).waitFor();
      } finally {
        await context.close();
      }
    }),

    runPhase('floor-plan backup capacity warning and cancel', async () => {
      const context = await observedContext({ viewport: { width: 1280, height: 800 } });
      try {
        const page = await context.newPage();
        await page.goto(url + '/fixture');
        await page.evaluate(() => new Promise((resolve, reject) => {
          const paddedPlan = (size) => {
            const bytes = new Uint8Array(size);
            bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
            const view = new DataView(bytes.buffer);
            view.setUint32(16, 96);
            view.setUint32(20, 60);
            return { blob: new Blob([bytes], { type: 'image/png' }), width: 96, height: 60 };
          };
          const data = {
            schemaVersion: 2, revision: 'capacity-r',
            floors: [
              { id: 'ground', name: 'Ground floor', plan: paddedPlan(16 * 1024 * 1024) },
              { id: 'upper', name: 'Upper floor', plan: paddedPlan(8 * 1024 * 1024) },
              { id: 'attic', name: 'Attic' },
            ],
            rooms: [], breakers: [], points: [],
          };
          const request = indexedDB.open('breaker-guru', 6);
          request.onupgradeneeded = () => request.result.createObjectStore('workspaces').put(data, 'sample');
          request.onsuccess = () => { request.result.close(); resolve(); };
          request.onerror = () => reject(request.error);
        }));
        await page.goto(url);
        const warning = page.locator('#plan-capacity-warning');
        assert.equal(await warning.getAttribute('hidden'), null);
        assert.equal(await warning.getAttribute('role'), 'status');
        assert.equal(await warning.evaluate(element => element.isConnected && !element.hidden), true);
        await combobox('View floor plan', page).selectOption({ label: 'Attic' });
        await page.locator('#plan-file').setInputFiles({ name: 'fictional-attic.png', mimeType: 'image/png', buffer: png });
        const preview = page.locator('#plan-preview');
        await preview.getByRole('heading', { name: 'Add floor plan: Attic' }).waitFor();
        assert.equal(await warning.getAttribute('hidden'), null);
        await preview.getByText(/unable to download a complete backup/).waitFor();
        assert.match(await warning.innerText(), /Cancel to leave this floor/);
        assert.match(await warning.innerText(), /directory-only backup is not a complete workspace backup/);
        await preview.getByRole('button', { name: 'Cancel' }).click();
        await preview.waitFor({ state: 'hidden' });
        await page.waitForFunction(() => document.getElementById('plan-capacity-warning').textContent === '');
        assert.equal(await warning.getAttribute('hidden'), null);
        await page.getByText('No floor-plan image. You can still use the device directory above.').waitFor();
        const stored = await page.evaluate(() => new Promise((resolve, reject) => {
          const open = indexedDB.open('breaker-guru');
          open.onsuccess = () => {
            const db = open.result;
            const read = db.transaction('workspaces').objectStore('workspaces').get('sample');
            read.onsuccess = () => {
              db.close();
              resolve(read.result.floors.map(floor => [floor.id, floor.plan?.blob.size ?? 0]));
            };
            read.onerror = () => reject(read.error);
          };
          open.onerror = () => reject(open.error);
        }));
        assert.deepEqual(stored, [['ground', 16 * 1024 * 1024], ['upper', 8 * 1024 * 1024], ['attic', 0]]);

        await page.goto(url + '/fixture');
        await page.evaluate(() => new Promise((resolve, reject) => {
          const bytes = new Uint8Array(12 * 1024 * 1024);
          bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
          const view = new DataView(bytes.buffer);
          view.setUint32(16, 96);
          view.setUint32(20, 60);
          const data = {
            schemaVersion: 2, revision: 'capacity-race',
            floors: [
              { id: 'ground', name: 'Ground floor', plan: { blob: new Blob([bytes], { type: 'image/png' }), width: 96, height: 60 } },
              { id: 'upper', name: 'Upper floor' },
            ],
            rooms: [], breakers: [], points: [],
          };
          const wipe = indexedDB.deleteDatabase('breaker-guru');
          wipe.onerror = () => reject(wipe.error);
          wipe.onsuccess = () => {
            const request = indexedDB.open('breaker-guru', 6);
            request.onupgradeneeded = () => request.result.createObjectStore('workspaces').put(data, 'sample');
            request.onsuccess = () => { request.result.close(); resolve(); };
            request.onerror = () => reject(request.error);
          };
        }));
        await page.goto(url);
        await page.evaluate(() => {
          const original = Blob.prototype.arrayBuffer;
          Blob.prototype.arrayBuffer = function () {
            const blob = this;
            return original.call(blob).then(buffer => blob.size > 1024 * 1024
              ? new Promise(resolve => setTimeout(() => resolve(buffer), 2000))
              : buffer);
          };
        });
        await combobox('View floor plan', page).selectOption({ label: 'Upper floor' });
        await page.locator('#plan-file').setInputFiles({ name: 'fictional-upper.png', mimeType: 'image/png', buffer: png });
        await preview.getByRole('heading', { name: 'Add floor plan: Upper floor' }).waitFor();
        await page.keyboard.press('Escape');
        await preview.waitFor({ state: 'hidden' });
        const choose = page.getByRole('button', { name: 'Choose floor-plan image' });
        await page.waitForFunction(() => {
          const button = document.getElementById('choose-plan');
          return button && !button.disabled && document.activeElement === button;
        }, null, { timeout: 500 });
        assert.equal(await choose.isDisabled(), false);
        await page.waitForTimeout(2200);
        assert.equal(await preview.isHidden(), true);
        assert.equal(await warning.evaluate(element => element.textContent), '');
        assert.equal(await choose.isDisabled(), false);
        const afterEscape = await page.evaluate(() => new Promise((resolve, reject) => {
          const open = indexedDB.open('breaker-guru');
          open.onsuccess = () => {
            const db = open.result;
            const read = db.transaction('workspaces').objectStore('workspaces').get('sample');
            read.onsuccess = () => {
              db.close();
              resolve(read.result.floors.map(floor => [floor.id, floor.plan?.blob.size ?? 0]));
            };
            read.onerror = () => reject(read.error);
          };
          open.onerror = () => reject(open.error);
        }));
        assert.deepEqual(afterEscape, [['ground', 12 * 1024 * 1024], ['upper', 0]]);

        await page.goto(url + '/fixture');
        await page.evaluate(planBytes => new Promise((resolve, reject) => {
          const data = {
            schemaVersion: 2, revision: 'policy-r',
            floors: [{
              id: 'ground', name: 'Ground floor',
              plan: { blob: new Blob([Uint8Array.from(planBytes)], { type: 'image/png' }), width: 96, height: 60 },
            }],
            rooms: [],
            breakers: [],
            points: [{
              id: 'p1', floorId: 'ground', roomId: null, name: 'West wall', kind: 'Outlet',
              placement: { x: 0.3, y: 0.24, futureCalibration: true }, assignment: null,
            }],
          };
          const wipe = indexedDB.deleteDatabase('breaker-guru');
          wipe.onerror = () => reject(wipe.error);
          wipe.onsuccess = () => {
            const request = indexedDB.open('breaker-guru', 6);
            request.onupgradeneeded = () => request.result.createObjectStore('workspaces').put(data, 'sample');
            request.onsuccess = () => { request.result.close(); resolve(); };
            request.onerror = () => reject(request.error);
          };
        }), [...png]);
        await page.goto(url);
        await page.locator('#plan-file').setInputFiles({ name: 'fictional-replacement.png', mimeType: 'image/png', buffer: png });
        await preview.getByRole('heading', { name: 'Replace floor plan: Ground floor' }).waitFor();
        const replace = preview.getByRole('button', { name: 'Replace floor plan' });
        await preview.getByRole('radio', { name: /Clear placements/ }).check();
        await preview.getByText(/cannot safely clear these pins/).waitFor();
        assert.equal(await replace.isDisabled(), true);
        await preview.getByRole('radio', { name: /Keep placements/ }).check();
        await page.waitForFunction(() => document.getElementById('plan-error').textContent === '');
        await page.waitForFunction(() => !document.getElementById('plan-confirm').disabled);
        assert.equal(await replace.isDisabled(), false);
        await replace.click();
        await preview.waitFor({ state: 'hidden' });
        const kept = await page.evaluate(() => new Promise((resolve, reject) => {
          const open = indexedDB.open('breaker-guru');
          open.onsuccess = () => {
            const db = open.result;
            const read = db.transaction('workspaces').objectStore('workspaces').get('sample');
            read.onsuccess = () => {
              db.close();
              resolve(read.result.points[0].placement);
            };
            read.onerror = () => reject(read.error);
          };
          open.onerror = () => reject(open.error);
        }));
        assert.deepEqual(kept, { x: 0.3, y: 0.24, futureCalibration: true });
      } finally {
        await context.close();
      }
    }),

    // Main panel pin: placed from its assigned room on a sketch and an image, moved, and cleared.
    runPhase('main panel map placement', async () => {
      const context = await observedContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
      try {
        const page = await context.newPage();
        await seedSnapshot(page, {
          schemaVersion: 2, revision: 'panel-pin',
          floors: [
            { id: 'attic', name: 'Attic' },
            { id: 'basement', name: 'Basement', sketch: { width: 1000, height: 750,
              rooms: [{ roomId: 'utility', x: 100, y: 150, width: 400, height: 300 }] } },
            { id: 'ground', name: 'Ground floor' },
          ],
          rooms: [{ id: 'utility', floorId: 'basement', name: 'Utility' }, { id: 'hall', floorId: 'ground', name: 'Hall' },
            { id: 'loft', floorId: 'attic', name: 'Loft' }],
          breakers: [], points: [],
        }, 6, { ground: { bytes: [...png], type: 'image/png', width: 96, height: 60 } });
        const configure = async room => {
          await button('Configure main panel', page).click();
          const dialog = page.getByRole('dialog', { name: 'Configure main panel', exact: true });
          await dialog.getByRole('combobox', { name: 'Panel room' }).selectOption({ label: room });
          const note = await dialog.locator('#panel-settings-preview').textContent();
          await button('Save panel settings', dialog).click();
          await dialog.waitFor({ state: 'hidden' });
          return note;
        };
        const pin = page.locator('.panel-pin');
        const mapStatus = page.locator('#map-status');
        await button('Configure main panel', page).waitFor();
        assert.equal(await button('Place panel on map', page).count(), 0);

        // A drawn room suggests its center, which stays a draft until saved.
        await configure('Utility · Basement');
        await button('Place panel on map', page).click();
        assert.equal(await combobox('View floor plan', page).inputValue(), 'basement');
        await page.getByRole('group', { name: 'Edit pin location: Main panel' }).waitFor();
        assert.deepEqual([await page.locator('#pin-x').inputValue(), await page.locator('#pin-y').inputValue()], ['30', '40']);
        assert.equal(await pin.count(), 0);
        await button('Cancel pin edit', page).click();
        assert.equal(await button('Place panel pin', page).evaluate(el => document.activeElement === el), true);
        await button('Place panel pin', page).click();
        const box = await page.locator('#saved-sketch').boundingBox();
        await page.touchscreen.tap(box.x + box.width * .25, box.y + box.height * .5);
        await mapStatus.getByText(/Location previewed/).waitFor();
        await button('Save pin location', page).click();
        await mapStatus.getByText('Pin location saved in this browser.').waitFor();
        assert.equal(await pin.evaluate(el => document.activeElement === el), true);
        const left = await pin.evaluate(el => parseFloat(el.style.left));
        assert.ok(Math.abs(left - 25) < 1, 'Pin saved at ' + left);

        // It survives a reload, and showing it does not start an edit.
        await page.reload();
        await button('Show panel on map', page).click();
        assert.equal(await pin.evaluate(el => document.activeElement === el), true);
        assert.equal(await page.locator('#placement-editor').isHidden(), true);

        // Changing rooms warns, clears the pin, and offers the new room's floor.
        assert.match(await configure('Hall · Ground floor'), /clears the panel pin/);
        assert.equal(await pin.count(), 0);
        await button('Place panel on map', page).click();
        assert.equal(await combobox('View floor plan', page).inputValue(), 'ground');
        assert.equal(await page.locator('#pin-x').inputValue(), '');
        await page.locator('#pin-x').fill('60');
        await page.locator('#pin-y').fill('35');
        await button('Save pin location', page).click();
        await button('Main panel pin · Hall', page).waitFor();
        await button('Move panel pin', page).click();
        await button('Clear pin…', page).click();
        await page.getByText(/removes only the panel’s location/).waitFor();
        await button('Clear pin', page).click();
        await mapStatus.getByText('Panel pin cleared. Its assigned room stays recorded.').waitFor();
        assert.equal(await pin.count(), 0);

        // A floor with nothing to place on explains what is needed.
        await configure('Loft · Attic');
        await button('Place panel on map', page).click();
        await mapStatus.getByText(/start a blank room sketch for Attic/).waitFor();
        assert.equal(await page.locator('#choose-plan').evaluate(el => document.activeElement === el), true);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      } finally {
        await context.close();
      }
    }),

    // 3. Full workspace backup handoff between isolated browsers, unknown-field guard,
    // and DELETE-confirmed local erase with anti-ABA stale-tab fencing.
    runPhase('workspace backup handoff, unknown-field guard, and local erase', async () => {
      const sourceContext = await observedContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
      const targetContext = await observedContext({ viewport: { width: 1280, height: 800 } });
      try {
        const source = await sourceContext.newPage();
        await seedSnapshot(source, {
          schemaVersion: 2,
          revision: 'export-r',
          floors: [
            { id: 'ground', name: 'Ground floor' },
            { id: 'upper', name: 'Upper floor' },
            { id: 'sketch-f', name: 'Sketch floor', sketch: { width: 1000, height: 750,
              rooms: [{ roomId: 'r1', x: 100, y: 120, width: 300, height: 220 }] } },
          ],
          rooms: [{ id: 'r1', floorId: 'sketch-f', name: 'Workshop' }],
          panelSettings: { roomId: 'r1', slotCount: 5 },
          recordedEmptySlots: [2],
          breakers: [{
            id: 'b1', panelId: 'main', positions: ['2', '4'], physicalSlots: [1, 3],
            name: 'Study', panelLabel: 'Old label', amps: 15, poles: 2,
          }],
          points: [
            { id: 'p1', floorId: 'ground', roomId: null, name: 'West wall', kind: 'Outlet',
              placement: { x: 0.37, y: 0.58 }, assignment: { breakerId: 'b1', confidence: 'verified', evidence: 'Tested' } },
            { id: 'p2', floorId: 'sketch-f', roomId: 'r1', name: 'Sketch lamp', kind: 'Light',
              placement: { x: 0.45, y: 0.72 }, assignment: { breakerId: 'b1', confidence: 'inferred', evidence: null } },
            { id: 'p3', floorId: 'ground', roomId: null, name: 'Entry switch', kind: 'Switch',
              switchDetails: { role: '3-way', style: 'Dimmer', targets: ['p1', 'p2'] }, assignment: null },
            { id: 'p4', floorId: 'ground', roomId: null, name: 'Lower outlet', kind: 'Outlet',
              assignment: { breakerId: 'b1', confidence: 'inferred', evidence: null } },
          ],
        }, 7, {
          ground: { bytes: [...png], type: 'image/png', width: 96, height: 60 },
          upper: { bytes: [...jpeg], type: 'image/jpeg', width: 80, height: 48 },
        });
        await source.getByText('4 of 4 devices').waitFor();

        // Download full workspace backup from touch context.
        const recency = source.locator('#backup-recency');
        await recency.getByText(/No complete backup is recorded/).waitFor();
        const [partialDownload] = await Promise.all([
          source.waitForEvent('download'),
          button('Download partial directory backup', source).click(),
        ]);
        assert.match(partialDownload.suggestedFilename(), /^breaker-guru-directory-partial-\d{4}-\d{2}-\d{2}\.json$/);
        await recency.getByText(/No complete backup is recorded/).waitFor();
        const [download] = await Promise.all([
          source.waitForEvent('download'),
          button('Download full workspace backup', source).click(),
        ]);
        assert.match(download.suggestedFilename(), /^breaker-guru-workspace-\d{4}-\d{2}-\d{2}\.json$/);
        const workspaceBytes = await readFile(await download.path());
        await recency.getByText(/No changes since then/).waitFor();
        await source.reload();
        await recency.getByText(/No changes since then/).waitFor();

        // Another tab's edit makes this tab stale; its export must not count
        // as a backup of the newer data.
        const editorTab = await sourceContext.newPage();
        await editorTab.goto(url);
        await button('Add floor', editorTab).click();
        await editorTab.getByLabel('Name', { exact: true }).fill('Attic');
        await submit(editorTab);
        await editorTab.locator('#backup-recency').getByText(/has changed since then/).waitFor();
        await recency.getByText(/older data/).waitFor();
        await Promise.all([
          source.waitForEvent('download'),
          button('Download full workspace backup', source).click(),
        ]);
        await source.getByText(/contains the older data shown in this tab/).waitFor();
        await button('Reload latest data', source).click();
        await recency.getByText(/has changed since then/).waitFor();
        await Promise.all([
          editorTab.waitForEvent('download'),
          button('Download full workspace backup', editorTab).click(),
        ]);
        await recency.getByText(/No changes since then/).waitFor();
        await editorTab.close();

        // Restore into clean 1280x800 desktop context while another empty tab holds a draft.
        const emptyTab = await targetContext.newPage();
        await emptyTab.goto(url);
        await button('Add device', emptyTab).click();
        await emptyTab.getByLabel('Name', { exact: true }).fill('Pre-delete draft');

        const target = await targetContext.newPage();
        await target.goto(url);
        await target.getByText('0 of 0 devices').waitFor();
        const chooseWorkspace = async (data = workspaceBytes, tab = target) => {
          const [chooser] = await Promise.all([
            tab.waitForEvent('filechooser'),
            button('Choose backup file', tab).click(),
          ]);
          await chooser.setFiles({ name: 'breaker-guru-workspace.json', mimeType: 'application/json', buffer: data });
        };
        await chooseWorkspace();
        const dialog = target.getByRole('dialog', { name: 'Replace this workspace?' });
        await dialog.getByText('Floor plans: 0 now → 2 after restore').waitFor();
        await dialog.getByText('Placed pins: 0 now → 2 after restore').waitFor();
        await dialog.getByText('Room sketches: 0 now → 1 after restore').waitFor();
        await dialog.getByText('Configured panel slots: Not configured now → 5 after restore').waitFor();
        await dialog.getByRole('button', { name: 'Replace workspace' }).click();
        await dialog.waitFor({ state: 'hidden' });

        await target.reload();
        await button('West wall · Ground floor · No room pin · Outlet · Verified', target).waitFor();
        assert.deepEqual(
          await target.getByRole('img', { name: 'Floor plan for Ground floor' })
            .evaluate(async img => { await img.decode(); return [img.naturalWidth, img.naturalHeight]; }),
          [96, 60],
        );
        // Exercise real archive decoding, not just the upload-image normalizer.
        const workspaceWire = JSON.parse(workspaceBytes.toString('utf8'));
        const corruptWorkspace = structuredClone(workspaceWire);
        const corruptImage = corruptWorkspace.records.floors.find(f => f.id === 'ground').plan;
        corruptImage.data = Buffer.from(corruptImage.data, 'base64').subarray(0, 33).toString('base64');
        corruptImage.bytes = 33;
        await chooseWorkspace(Buffer.from(JSON.stringify(corruptWorkspace)));
        await target.getByText(/Nothing was imported.*decoded and safely normalized/).waitFor();
        await button('West wall · Ground floor · No room pin · Outlet · Verified', target).waitFor();

        const taggedWorkspace = structuredClone(workspaceWire);
        const taggedPlan = taggedWorkspace.records.floors.find(f => f.id === 'upper').plan;
        const identityExif = Buffer.from(exif);
        identityExif[28] = 1;
        const originalJpeg = Buffer.from(taggedPlan.data, 'base64');
        const taggedJpeg = Buffer.concat([originalJpeg.subarray(0, 2), identityExif, originalJpeg.subarray(2)]);
        taggedPlan.data = taggedJpeg.toString('base64');
        taggedPlan.bytes = taggedJpeg.length;
        await button('Move pin: West wall · Ground floor · No room', target).click();
        await target.locator('#pin-x').fill('93');
        await chooseWorkspace(Buffer.from(JSON.stringify(taggedWorkspace)));
        await dialog.getByRole('button', { name: 'Replace workspace' }).click();
        await dialog.waitFor({ state: 'hidden' });
        await target.locator('#placement-editor').waitFor({ state: 'hidden' });
        assert.equal(await target.locator('#pin-x').inputValue(), '');
        const [normalizedDownload] = await Promise.all([
          target.waitForEvent('download'),
          button('Download full workspace backup', target).click(),
        ]);
        const normalized = JSON.parse(await readFile(await normalizedDownload.path(), 'utf8'));
        const normalizedJpeg = normalized.records.floors.find(f => f.id === 'upper').plan;
        assert.equal(Buffer.from(normalizedJpeg.data, 'base64').includes(Buffer.from('Exif\u0000\u0000')), false);
        assert.deepEqual(normalized.records.floors.find(f => f.id === 'sketch-f').sketch,
          workspaceWire.records.floors.find(f => f.id === 'sketch-f').sketch);
        await target.reload();
        await button('West wall · Ground floor · No room pin · Outlet · Verified', target).waitFor();
        await combobox('View floor plan', target).selectOption({ label: 'Upper floor' });
        assert.deepEqual(await target.getByRole('img', { name: 'Floor plan for Upper floor' })
          .evaluate(async img => { await img.decode(); return [img.naturalWidth, img.naturalHeight]; }), [80, 48]);
        await combobox('View floor plan', target).selectOption({ label: 'Ground floor' });
        await button('West wall · Ground floor · No room pin · Outlet · Verified', target).waitFor();

        await button('Show panel layout', target).click();
        const layout = target.getByRole('region', { name: 'Panel layout', exact: true });
        await layout.getByText('Slot 2 · Recorded empty', { exact: true }).waitFor();
        await layout.getByRole('button', { name: /^Linked slots 1 and 3/ }).waitFor();
        await button('View assigned room', target).click();
        assert.equal(await target.evaluate(() => document.activeElement.id), 'record-r1');
        // The panel room is on another floor, and the map follows the current floor.
        await combobox('View floor plan', target).selectOption({ label: 'Ground floor' });

        // Circuit/map UI integration across an image and a sketch, with a filtered
        // and an unplaced device. Show an excluded device without changing search.
        const slot = layout.getByRole('button', { name: /^Linked slots 1 and 3/ });
        await slot.focus();
        await target.keyboard.press('Enter');
        assert.equal(await slot.evaluate(el => document.activeElement === el), true);
        assert.equal(await slot.getAttribute('aria-pressed'), 'true');
        await target.getByRole('link', { name: 'Map', exact: true }).click();
        await target.getByText('Selected circuit: 2, 4 · Study · 3 linked devices').waitFor();
        await target.getByText(/Ground floor \(current floor\) · 1 placed · 1 unplaced/).waitFor();
        await target.getByText(/Sketch floor · 1 placed · 0 unplaced/).waitFor();
        const groundPin = button('West wall · Ground floor · No room pin · Outlet · Verified', target);
        const sketchPin = button('Sketch lamp · Sketch floor · Workshop pin · Light · Inferred', target);
        assert.equal(await groundPin.getAttribute('aria-description'), 'On selected circuit');
        await target.getByText('Selected circuit: 1 unplaced on this floor.').waitFor();
        assert.equal(await button('Show on map: Lower outlet · Ground floor · No room', target).count(), 0);
        const search = target.getByRole('searchbox', { name: 'Search devices' });
        await search.fill('Sketch lamp');
        await target.getByText(/No placed devices on the selected circuit match the current filters/).waitFor();
        assert.equal(await groundPin.count(), 0);
        await button('View floor: Sketch floor', target).click();
        await sketchPin.waitFor();
        assert.equal(await sketchPin.getAttribute('aria-description'), 'On selected circuit');
        await button('Show on map: Sketch lamp · Sketch floor · Workshop', target).click();
        assert.equal(await sketchPin.evaluate(el => document.activeElement === el), true);
        assert.equal(await search.inputValue(), 'Sketch lamp');
        await button('West wall · Ground floor · No room · Verified', target).click();
        const detail = target.getByRole('region', { name: 'Device details: West wall' });
        await detail.getByRole('button', { name: 'Show selected device on map' }).click();
        await groundPin.waitFor();
        await target.getByText(/visible for context even though it does not match the filters/).waitFor();
        assert.equal(await search.inputValue(), 'Sketch lamp');
        await groundPin.focus();
        await target.keyboard.press('Enter');
        assert.equal(await groundPin.getAttribute('aria-pressed'), 'true');
        await button('Clear map selection', target).click();
        await target.getByText('No circuit selected.', { exact: true }).waitFor();
        assert.equal(await search.inputValue(), 'Sketch lamp');
        await target.reload();
        await groundPin.waitFor();

        // The restore preview must not overwrite a concurrent write or lose images
        // when IndexedDB denies the actual transaction.
        const writer = await targetContext.newPage();
        await writer.goto(url);
        await chooseWorkspace();
        await dialog.waitFor();
        await button('Edit breaker: 2, 4 · Study', writer).click();
        await writer.getByLabel('Existing panel label (optional)').fill('New local label');
        await submit(writer);
        const replaceWorkspace = dialog.getByRole('button', { name: 'Replace workspace' });
        await replaceWorkspace.click();
        await dialog.getByText(/Not restored.*changed in another tab/).waitFor();
        await writer.close();
        const assertWorkspacePreserved = async () => {
          await target.getByText('Panel label: New local label').waitFor();
          await button('West wall · Ground floor · No room pin · Outlet · Verified', target).waitFor();
          assert.deepEqual(await target.getByRole('img', { name: 'Floor plan for Ground floor' })
            .evaluate(async img => { await img.decode(); return [img.naturalWidth, img.naturalHeight]; }), [96, 60]);
        };
        await target.reload();
        await assertWorkspacePreserved();
        await chooseWorkspace();
        await dialog.waitFor();
        await target.evaluate(() => {
          Object.defineProperty(window, 'indexedDB', { get() { throw new Error('Storage denied'); } });
        });
        await replaceWorkspace.click();
        await dialog.getByText(/Not restored.*No changes were applied/).waitFor();
        await target.reload();
        await assertWorkspacePreserved();

        // Local erase requires typing DELETE and fences out pre-delete empty tab.
        const openErase = () => button('Delete local workspace', target).click();
        const erase = target.getByRole('dialog', { name: 'Delete local workspace?' });
        const eraseConfirm = erase.getByRole('button', { name: 'Delete workspace permanently' });
        const confirmation = erase.getByRole('textbox', { name: 'Type DELETE to confirm' });
        const pinX = target.locator('#pin-x');
        const pinEditor = target.locator('#placement-editor');
        await button('Move pin: West wall · Ground floor · No room', target).click();
        await pinX.fill('83');
        await openErase();
        await confirmation.fill('delete');
        assert.equal(await eraseConfirm.isDisabled(), true);
        await target.keyboard.press('Escape');
        await erase.waitFor({ state: 'hidden' });
        assert.equal(await pinEditor.isVisible(), true);
        assert.equal(await pinX.inputValue(), '83');
        await assertWorkspacePreserved();

        await openErase();
        await confirmation.fill('DELETE');
        await target.evaluate(() => {
          Object.defineProperty(window, 'indexedDB', { get() { throw new Error('Storage denied'); } });
        });
        await eraseConfirm.click();
        await erase.getByText(/Not deleted.*Records and images are unchanged/).waitFor();
        assert.equal(await pinX.inputValue(), '83');
        await target.reload();
        await assertWorkspacePreserved();
        await button('Move pin: West wall · Ground floor · No room', target).click();
        await pinX.fill('91');
        await openErase();
        await confirmation.fill('DELETE');
        await eraseConfirm.click();
        await erase.waitFor({ state: 'hidden' });
        await pinEditor.waitFor({ state: 'hidden' });
        assert.equal(await pinX.inputValue(), '');
        await target.reload();
        await target.getByText('0 of 0 devices').waitFor();
        await target.locator('#backup-recency').getByText(/No complete backup is recorded/).waitFor();
        const keys = await target.evaluate(() => new Promise((resolve, reject) => {
          const open = indexedDB.open('breaker-guru');
          open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction('workspaces');
            const req = tx.objectStore('workspaces').getAllKeys();
            tx.oncomplete = () => { db.close(); resolve(req.result); };
            tx.onabort = () => reject(tx.error);
          };
          open.onerror = () => reject(open.error);
        }));
        assert.deepEqual(keys, ['workspace-reset-revision']);
        await button('Save', emptyTab).click();
        await emptyTab.getByText(/Not saved.*another tab/).waitFor();

        // Unknown nested array metadata in IndexedDB blocks lossy restore and erase.
        const guardPage = await sourceContext.newPage();
        await guardPage.goto(url);
        await button('Edit breaker: 2, 4 · Study', guardPage).click();
        await guardPage.locator('#name').fill('Draft label');
        // The persisted data can gain metadata even while the draft is open.
        const revision = await guardPage.evaluate(() => new Promise((resolve, reject) => {
          const open = indexedDB.open('breaker-guru');
          open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction('workspaces', 'readwrite');
            const store = tx.objectStore('workspaces');
            const read = store.get('sample');
            read.onsuccess = () => {
              read.result.breakers[0].positions.futureLayout = { keep: true };
              read.result.rooms[0].futureRoom = 'blue';
              read.result.points[0].futureDevice = 'green';
              read.result.points[2].switchDetails.futureMode = 'blue';
              store.put(read.result, 'sample');
            };
            tx.oncomplete = () => { db.close(); resolve(read.result.revision); };
            tx.onabort = () => reject(tx.error);
          };
          open.onerror = () => reject(open.error);
        }));
        await button('Save', guardPage).click();
        await guardPage.locator('#error').getByText(/cannot safely edit.*Open a version/).waitFor();
        assert.equal(await guardPage.locator('#name').inputValue(), 'Draft label');
        const stored = () => guardPage.evaluate(async () => (await import('/storage.js')).load());
        assert.equal((await stored()).revision, revision);
        await guardPage.reload();
        await button('Edit breaker: 2, 4 · Study', guardPage).waitFor();
        await button('View details: Entry switch · Ground floor · No room', guardPage).click();
        await button('Manage switch controls', guardPage).click();
        await button('Save switch controls', guardPage).click();
        await guardPage.locator('#switch-error').getByText(/Not saved.*cannot safely edit.*Open a version/).waitFor();
        const refused = await stored();
        assert.equal(refused.revision, revision);
        assert.equal(refused.points[2].switchDetails.futureMode, 'blue');
        await button('Cancel', guardPage).click();
        await guardPage.locator('#house-floors').getByRole('button', { name: /^Sketch floor/ }).click();
        for (const [label, name] of [['room: Workshop on Sketch floor', 'Studio'], ['device: West wall · Ground floor · No room', 'West lamp']]) {
          await button('Edit ' + label, guardPage).click();
          await guardPage.locator('#name').fill(name);
          await submit(guardPage);
        }
        const edited = await stored();
        assert.equal(edited.rooms[0].name, 'Studio');
        assert.equal(edited.rooms[0].futureRoom, 'blue');
        assert.equal(edited.points[0].name, 'West lamp');
        assert.equal(edited.points[0].futureDevice, 'green');
        await guardPage.getByText(/This workspace contains data this version does not understand/).waitFor();
        assert.equal(await button('Download full workspace backup', guardPage).isDisabled(), true);
        // Full backup restore must be refused even though the incoming archive is valid.
        assert.equal(await button('Delete local workspace', guardPage).isDisabled(), true);
        await chooseWorkspace(workspaceBytes, guardPage);
        const blocked = guardPage.getByRole('dialog', { name: 'Replace this workspace?' });
        await blocked.getByText(/cannot safely handle/).waitFor();
        assert.equal(await blocked.getByRole('button', { name: 'Replace workspace' }).isDisabled(), true);
        await guardPage.reload();
        const future = await guardPage.evaluate(() => new Promise((resolve, reject) => {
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
        assert.deepEqual(future, { keep: true });
      } finally {
        await sourceContext.close();
        await targetContext.close();
      }
    }),

    // 4. Print allowlist & multi-page PDF pagination, panel layout fallback,
    // overflowing preview focus, older-app VersionError fence, and invalid snapshot guard.
    runPhase('print PDF, layout fallback, and snapshot guards', async () => {
      const context = await observedContext({ viewport: { width: 360, height: 640 }, timezoneId: 'America/Los_Angeles' });
      try {
        const page = await context.newPage();
        // Already March 2 in UTC, still March 1 locally.
        await page.clock.setFixedTime('2026-03-02T06:30:00Z');
        const printRows = Array.from({ length: 52 }, (_, index) => ({
          id: 'print-device-' + index, floorId: index ? 'upper' : 'ground',
          roomId: index ? 'hall' : null, name: 'Fixture ' + String(index).padStart(2, '0'),
          kind: 'Light', assignment: { breakerId: index ? 'b-large' : 'b-small',
            confidence: index ? 'inferred' : 'verified', evidence: 'PRIVATE-EVIDENCE' },
        }));
        await seedSnapshot(page, {
          schemaVersion: 2, revision: 'print-r', homeAddress: 'PRIVATE-HOME-DETAIL',
          floors: [{ id: 'ground', name: 'Ground floor' }, { id: 'upper', name: 'Second floor' }],
          rooms: [{ id: 'hall', floorId: 'upper', name: 'Fixture hall' }],
          breakers: [
            { id: 'b-large', panelId: 'main', positions: ['10', '12'], name: 'Upper fixtures',
              panelLabel: 'Recorded panel text', amps: 15, poles: 2 },
            { id: 'b-small', panelId: 'main', positions: ['2'], name: 'Ground fixtures',
              panelLabel: null, amps: null, poles: null },
            { id: 'b-alias', panelId: 'main', positions: ['02'], name: 'Alias', panelLabel: null, amps: 20, poles: null },
            { id: 'b-custom', panelId: 'main', positions: ['A-3'], name: 'Custom', panelLabel: null, amps: null, poles: null },
            { id: 'b-left', panelId: 'main', positions: ['13', '15'], physicalSlots: [13, 15], name: 'Left pair', panelLabel: null, amps: null, poles: null },
            { id: 'b-right', panelId: 'main', positions: ['16', '18'], physicalSlots: [16, 18], name: 'Right pair', panelLabel: null, amps: null, poles: null },
          ],
          points: [...printRows, { id: 'unassigned', floorId: 'ground', roomId: null, kind: 'Outlet',
            name: 'PRIVATE-UNASSIGNED', assignment: null }],
        }, 7, { ground: { bytes: [...png], type: 'image/png', width: 96, height: 60 } });
        await page.getByText('53 of 53 devices').waitFor();

        // Older app DB version (7) cannot reopen upgraded v8 workspace.
        assert.equal(await page.evaluate(() => new Promise(resolve => {
          const older = indexedDB.open('breaker-guru', 7);
          older.onerror = () => resolve(older.error.name);
          older.onsuccess = () => { older.result.close(); resolve('unexpected'); };
        })), 'VersionError');

        // Overflowing delete preview opens scrolled to top at heading, not Confirm button.
        await button('Delete breaker: 10, 12 · Upper fixtures', page).click();
        const longDel = page.getByRole('dialog', { name: 'Delete breaker?' });
        const heading = longDel.getByRole('heading', { name: 'Delete breaker?' });
        await heading.waitFor();
        assert.equal(await longDel.evaluate(el => el.scrollTop), 0);
        assert.equal(await heading.evaluate(el => document.activeElement === el), true);

        // An open modal captures scrolling, over its content (past its end) and its backdrop.
        const pageTop = await page.evaluate(() => window.scrollY);
        const modalBox = await longDel.boundingBox();
        await page.mouse.move(modalBox.x + modalBox.width / 2, modalBox.y + modalBox.height / 2);
        await page.mouse.wheel(0, 20_000);
        await page.waitForFunction(el => el.scrollTop > 0 &&
          el.scrollTop + el.clientHeight >= el.scrollHeight - 1, await longDel.elementHandle());
        const wheelPage = async () => {
          await page.waitForTimeout(250); // End the previous wheel gesture so this one picks a new target.
          await page.mouse.wheel(0, 400);
          await page.waitForTimeout(250);
          return page.evaluate(() => window.scrollY);
        };
        assert.equal(await wheelPage(), pageTop, 'Scrolling past the modal end leaves the page still.');
        await page.mouse.move(2, 2);
        assert.equal(await wheelPage(), pageTop, 'Scrolling over the backdrop leaves the page still.');
        await page.keyboard.press('Escape');
        await longDel.waitFor({ state: 'hidden' });
        assert.notEqual(await wheelPage(), pageTop, 'The page scrolls again once the modal closes.');

        // Long linked-device lists stay collapsed, and an opened one survives a re-render.
        // From deep in the list, the bulk bar stays reachable without covering the focused control,
        // and clearing the selection keeps the reader's place.
        const deepBox = page.getByRole('checkbox', { name: /^Select Fixture 40 · / });
        const barTop = () => page.locator('#points').evaluate(points => points.getBoundingClientRect().top);
        const listTop = await barTop();
        const scrolled = await page.evaluate(() => window.scrollY);
        await page.getByRole('checkbox', { name: /^Select Fixture 00 · / }).evaluate(box => box.click());
        assert.equal(await barTop() + await page.evaluate(() => window.scrollY), listTop + scrolled,
          'Selecting a device does not move the list.');
        await deepBox.check();
        await page.evaluate(() => { document.activeElement.blur(); window.scrollBy(0, 1500); });
        await page.getByRole('button', { name: 'View details: Fixture 40 · Second floor · Fixture hall', exact: true }).focus();
        assert.ok(await page.evaluate(() => document.activeElement.getBoundingClientRect().top >=
          document.querySelector('#bulk-actions').getBoundingClientRect().bottom), 'Focus stays clear of the bulk bar.');
        const place = await page.evaluate(() => window.scrollY);
        await page.locator('#review-bulk').focus();
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'clear-selection');
        assert.equal(await page.evaluate(() => window.scrollY), place, 'Focusing the stuck bar keeps the scroll position.');
        // A locator click would first scroll the sticky bar toward its place in the page.
        const clearBox = await button('Clear selection', page).boundingBox();
        await page.mouse.click(clearBox.x + clearBox.width / 2, clearBox.y + clearBox.height / 2);
        assert.equal(await page.evaluate(() => window.scrollY), place, 'Clearing keeps the scroll position.');
        assert.ok(await page.evaluate(() => {
          const card = document.activeElement.getBoundingClientRect();
          return document.activeElement.localName === 'article' && card.bottom > 0 && card.top < innerHeight;
        }), 'Clearing focuses a card that is on screen.');

        const longCard = page.locator('#record-b-large');
        const longLink = button('Fixture 01 · Second floor · Fixture hall · Inferred', longCard);
        assert.equal(await longLink.isVisible(), false);
        await longCard.getByText('Linked devices: 51', { exact: true }).click();
        await longLink.waitFor();
        await button('Select circuit: 10, 12 · Upper fixtures', page).click();
        assert.equal(await longLink.isVisible(), true);
        await longCard.getByText('Linked devices: 51', { exact: true }).click();

        // Panel layout conflict & nonstandard fallback.
        await button('Show panel layout', page).click();
        const layout = page.getByRole('region', { name: 'Panel layout', exact: true });
        await layout.getByText('Slot 2 · Conflicting entries', { exact: true }).waitFor();
        await layout.getByText('Not a positive whole-number label').waitFor();

        // Printing without preview exposes no workspace data; print preview paginates safely.
        await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
        await page.emulateMedia({ media: 'print' });
        const paper = page.locator('#panel-print-output');
        await paper.getByText(/No workspace data was printed/).waitFor();
        assert.equal(await page.locator('main').isVisible(), false);
        await page.emulateMedia({ media: 'screen' });

        await button('Preview panel print', page).click();
        const preview = page.getByRole('dialog', { name: 'Panel print preview' });
        await preview.getByText('Unassigned devices: 1 · Inferred links (not verified): 51').waitFor();
        assert.equal(await preview.getByRole('img').count(), 0);
        assert.doesNotMatch(await preview.innerText(), /PRIVATE-[A-Z-]+/);

        await page.evaluate(() => {
          const nativePrint = window.print;
          window.print = () => { window.dispatchEvent(new Event('beforeprint')); window.print = nativePrint; };
        });
        await preview.getByRole('button', { name: 'Print or save as PDF' }).click();
        await page.emulateMedia({ media: 'print' });
        await paper.getByText('Main panel · Breaker directory').waitFor();
        await paper.getByText('Print date: 2026-03-01', { exact: true }).waitFor();
        await paper.getByText('Verified is a recorded observation, not confirmation that a circuit is off or safe.', { exact: true }).waitFor();
        assert.equal(await preview.isVisible(), false);
        assert.equal(await page.locator('main').isVisible(), false);
        assert.equal(await paper.locator('thead').evaluate(header => getComputedStyle(header).display), 'table-header-group');
        assert.equal(await paper.locator('tbody tr').first().evaluate(row => getComputedStyle(row).breakInside), 'avoid');
        assert.equal(await paper.getByRole('img').count(), 0);
        assert.doesNotMatch(await paper.innerText(), /PRIVATE-[A-Z-]+|Panel print preview/);
        const pdf = await page.pdf({ format: 'Letter', preferCSSPageSize: true });
        assert.ok((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length >= 2);
        await page.emulateMedia({ media: 'screen' });

        // The panel-door card prints from the same preview, with the same allowlist, on one page here.
        await preview.getByRole('radio', { name: /^Panel-door card/ }).check();
        await preview.getByText('Conflicting entries, listed below').waitFor();
        await preview.getByText('+ 45 more in the full directory (45 inferred)', { exact: true }).waitFor();
        assert.ok(await preview.evaluate(el => el.scrollWidth <= el.clientWidth), 'The card fits a phone-width preview.');
        const cardTop = async name => (await preview.getByRole('rowheader', { name, exact: true }).boundingBox()).y;
        assert.ok(await cardTop('17') - await cardTop('16 & 18') > 10, 'Staggered linked pairs keep their row offset.');
        // The preview stays open past local midnight; the paper carries the day it prints.
        await page.clock.setFixedTime('2026-03-02T08:30:00Z');
        await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
        await page.emulateMedia({ media: 'print' });
        await paper.getByText('Main panel · Panel-door card').waitFor();
        await paper.getByText('Print date: 2026-03-02', { exact: true }).waitFor();
        await paper.getByText('Verified (no asterisk) is a recorded observation, not confirmation that a circuit is off or safe.', { exact: true }).waitFor();
        assert.doesNotMatch(await paper.innerText(), /PRIVATE-[A-Z-]+|Panel print preview/);
        const cardPdf = await page.pdf({ format: 'Letter', preferCSSPageSize: true });
        assert.equal((cardPdf.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length, 1);
        await page.emulateMedia({ media: 'screen' });
        await page.keyboard.press('Escape');
        await preview.waitFor({ state: 'hidden' });

        await page.waitForFunction(() => document.activeElement.id === 'open-print-preview');
        await page.emulateMedia({ media: 'print' });
        await paper.getByText(/No workspace data was printed/).waitFor();
        assert.equal(await paper.getByRole('table').count(), 0);
        assert.equal(await page.locator('main').isVisible(), false);
        await page.emulateMedia({ media: 'screen' });

        // Corrupt snapshot refuses load without mutating storage.
        const badContext = await observedContext();
        try {
          const badPage = await badContext.newPage();
          const invalid = { ...legacy, outlets: [{ ...legacy.outlets[0], breakerId: 'missing' }] };
          await seedSnapshot(badPage, invalid, 1);
          await badPage.getByText(/Cannot open local data/).waitFor();
          assert.equal(await button('Add device', badPage).isDisabled(), true);
          const unchanged = await badPage.evaluate(() => new Promise((resolve, reject) => {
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

        } finally {
          await badContext.close();
        }
      } finally {
        await context.close();
      }
    }),
    runPhase('in-memory downloads after a database upgrade', async () => {
      const context = await observedContext();
      try {
        const tab = await context.newPage();
        await tab.goto(url);
        const marker = () => tab.evaluate(() => localStorage.getItem('breaker-guru-last-backup'));
        const status = tab.locator('#backup-status');
        const directory = button('Download directory backup', tab);
        const full = button('Download full workspace backup', tab);
        const download = async control => {
          await control.focus();
          const [file] = await Promise.all([tab.waitForEvent('download'), control.press('Enter')]);
          await tab.waitForFunction(() => !document.querySelector('#download-backup').disabled);
          assert.ok(await control.evaluate(el => document.activeElement === el));
          return JSON.parse(await readFile(await file.path(), 'utf8'));
        };
        await tab.locator('#backup-recency').getByText(/No complete backup/).waitFor();
        await download(directory);
        const saved = await marker();
        assert.ok(saved);
        await button('Add floor', tab).click();
        await tab.getByLabel('Name', { exact: true }).fill('Fictional gallery');
        // Ground level keeps the directory-only backup complete.
        await tab.getByLabel('Level', { exact: true }).fill('0');
        await submit(tab);
        await tab.locator('#backup-recency').getByText(/has changed since then/).waitFor();

        // A download error after successful verification must not trigger a retry.
        await tab.evaluate(() => {
          document.querySelector('#download-full-backup').addEventListener('click', () => {
            document.querySelector('#open-erase-preview').focus();
          }, { once: true });
          const create = URL.createObjectURL;
          URL.createObjectURL = () => {
            URL.createObjectURL = create;
            throw new Error('Download unavailable');
          };
        });
        await full.click();
        await status.getByText(/Cannot export.*Download unavailable/).waitFor();
        assert.equal(await tab.evaluate(() => document.activeElement.id), 'open-erase-preview');
        assert.equal(await marker(), saved);

        const newer = await context.newPage();
        await newer.goto(url + '/fixture');
        await newer.evaluate(() => new Promise((resolve, reject) => {
          const open = indexedDB.open('breaker-guru', 9);
          open.onsuccess = () => { open.result.close(); resolve(); };
          open.onerror = () => reject(open.error);
        }));
        for (const [control, version] of [[directory, 1], [full, 7]]) {
          const file = await download(control);
          assert.equal(file.version, version);
          assert.equal(file.records.floors.at(-1).name, 'Fictional gallery');
          await status.getByText(/Freshness is unknown.*Keep this file before reloading/).waitFor();
          await tab.locator('#backup-recency').getByText(/freshness is unknown/).waitFor();
          assert.equal(await marker(), saved);
        }
      } finally {
        await context.close();
      }
    }),

    runPhase('backup freshness across two tabs without BroadcastChannel', async () => {
      const context = await observedContext();
      try {
        await context.addInitScript(() => { delete window.BroadcastChannel; });
        const older = await context.newPage();
        const editor = await context.newPage();
        const recency = tab => tab.locator('#backup-recency');
        const marker = () => editor.evaluate(() => localStorage.getItem('breaker-guru-last-backup'));
        const download = async (tab, name) => {
          const [file] = await Promise.all([tab.waitForEvent('download'), button(name, tab).click()]);
          return JSON.parse(await readFile(await file.path(), 'utf8'));
        };
        await older.goto(url);
        await recency(older).getByText(/No complete backup/).waitFor();
        await editor.goto(url);
        await button('Add floor', editor).click();
        await editor.getByLabel('Name', { exact: true }).fill('Fictional loft');
        // Ground level keeps the directory-only backup complete.
        await editor.getByLabel('Level', { exact: true }).fill('0');
        await submit(editor);

        const directory = await download(older, 'Download directory backup');
        assert.equal(directory.version, 1);
        assert.equal(directory.partial, false);
        assert.equal(directory.records.floors.length, 1);
        await recency(older).getByText(/older data.*Reload/).waitFor();
        await older.locator('#backup-status').getByText(/older data.*Reload/).waitFor();
        assert.equal(await marker(), null);

        const latest = await download(editor, 'Download full workspace backup');
        assert.equal(latest.version, 7);
        assert.equal(latest.records.floors.at(-1).name, 'Fictional loft');
        await recency(editor).getByText(/No changes since then/).waitFor();
        const saved = await marker();
        assert.ok(JSON.parse(saved).revision);
        const stale = await download(older, 'Download full workspace backup');
        assert.equal(stale.records.floors.length, 1);
        await older.locator('#backup-status').getByText(/Full backup.*older data.*Reload/).waitFor();
        assert.equal(await marker(), saved);

        await button('Reload latest data', older).click();
        await recency(older).getByText(/No changes since then/).waitFor();
        const current = await download(older, 'Download directory backup');
        assert.deepEqual(current.records.floors, latest.records.floors);
        assert.equal(await marker(), saved);

        // A new complete backup in the editor triggers a storage event. The
        // other tab must detect the mismatch even before its next download.
        await button('Add floor', editor).click();
        await editor.getByLabel('Name', { exact: true }).fill('Fictional studio');
        await editor.getByLabel('Level', { exact: true }).fill('0');
        await submit(editor);
        await recency(editor).getByText(/has changed since then/).waitFor();
        await download(editor, 'Download directory backup');
        await recency(editor).getByText(/No changes since then/).waitFor();
        await recency(older).getByText(/older data.*Reload/).waitFor();
        assert.notEqual(await marker(), saved);
      } finally {
        await context.close();
      }
    }),

    // 5. Directory-only backup handoff and transactional guards (independent
    // from full workspace restore, including the same-revision metadata race).
    runPhase('directory backup and transactional restore guards', async () => {
      const sourceContext = await observedContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
      const targetContext = await observedContext({ viewport: { width: 360, height: 640 } });
      try {
        const source = await sourceContext.newPage();
        await seedSnapshot(source, legacy, 1);
        await button('West wall · Ground floor · No room · Inferred', source).waitFor();
        await button('Edit device: West wall · Ground floor · No room', source).click();
        await combobox('Confidence', source).selectOption('verified');
        await source.getByRole('textbox', { name: 'Evidence note (optional)' }).fill('Fictional observation');
        await submit(source);
        await button('Add device', source).click();
        await source.getByLabel('Name', { exact: true }).fill('Lower outlet');
        await submit(source);
        const rows = tab => tab.getByRole('region', { name: 'Devices', exact: true }).locator('article');
        const sourceIds = await rows(source).evaluateAll(items => items.map(row => row.id).sort());
        const [download] = await Promise.all([
          source.waitForEvent('download'),
          button('Download directory backup', source).click(),
        ]);
        assert.match(download.suggestedFilename(), /^breaker-guru-directory-\d{4}-\d{2}-\d{2}\.json$/);
        await source.locator('#backup-recency').getByText(/No changes since then/).waitFor();
        const buffer = await readFile(await download.path());
        const target = await targetContext.newPage();
        await target.goto(url);
        await target.getByText('0 of 0 devices').waitFor();
        const pickFile = (data = buffer) => target.locator('#backup-file')
          .setInputFiles({ name: 'test-directory.json', mimeType: 'application/json', buffer: data });
        const preview = target.getByRole('dialog', { name: 'Replace this directory?' });
        const confirm = preview.getByRole('button', { name: 'Replace directory' });

        await pickFile();
        await preview.getByText('Devices: 0 now → 2 after restore').waitFor();
        await target.keyboard.press('Escape');
        await preview.waitFor({ state: 'hidden' });
        await target.reload();
        await target.getByText('0 of 0 devices').waitFor();
        await pickFile();
        await preview.getByText('Devices: 0 now → 2 after restore').waitFor();
        await confirm.click();
        await preview.waitFor({ state: 'hidden' });
        await target.reload();
        await button('West wall · Ground floor · No room · Verified', target).waitFor();
        await target.getByText('Evidence: Fictional observation').waitFor();
        assert.deepEqual(await rows(target).evaluateAll(items => items.map(row => row.id).sort()), sourceIds);
        assert.equal(await rows(target).getByText('Unassigned', { exact: true }).count(), 1);

        await pickFile(Buffer.from('{this is not valid'));
        await target.getByText(/Nothing was imported.*not valid backup JSON/).waitFor();
        await pickFile(Buffer.from(JSON.stringify({ ...JSON.parse(buffer), extra: ' '.repeat(1_048_577) })));
        await target.getByText(/Nothing was imported.*1 MB/).waitFor();
        await pickFile(Buffer.from(JSON.stringify({ ...JSON.parse(buffer), version: 2 })));
        await target.getByText(/Nothing was imported.*unsupported/).waitFor();

        // A concurrent change after preview must win over a stale restore.
        await pickFile();
        await preview.getByText('Devices: 2 now → 2 after restore').waitFor();
        const writer = await targetContext.newPage();
        await writer.goto(url);
        await button('Edit device: Lower outlet · Ground floor · No room', writer).click();
        await writer.getByLabel('Name', { exact: true }).fill('Changed by another tab');
        await submit(writer);
        await confirm.click();
        await preview.getByText(/Not restored.*another tab/).waitFor();
        assert.equal(await confirm.isDisabled(), true);
        await writer.close();
        await target.reload();
        await button('Edit device: Changed by another tab · Ground floor · No room', target).waitFor();

        await pickFile();
        await preview.getByText('Devices: 2 now → 2 after restore').waitFor();
        await target.evaluate(() => {
          Object.defineProperty(window, 'indexedDB', { get() { throw new Error('Storage denied'); } });
        });
        await confirm.click();
        await preview.getByText(/Not restored.*No changes were applied/).waitFor();
        await target.reload();
        await button('Edit device: Changed by another tab · Ground floor · No room', target).waitFor();

        // Async file decoding cannot overwrite an editor opened while it waits.
        await target.evaluate(() => {
          const read = File.prototype.arrayBuffer;
          File.prototype.arrayBuffer = function () {
            return new Promise(resolve => { window.releaseBackupRead = resolve; }).then(() => {
              File.prototype.arrayBuffer = read;
              return read.call(this);
            });
          };
        });
        await pickFile();
        await target.getByText('Reading the backup file…').waitFor();
        await button('Edit device: Changed by another tab · Ground floor · No room', target).click();
        const draft = target.getByRole('dialog', { name: 'Edit device' });
        await draft.getByLabel('Name', { exact: true }).fill('Unsaved pre-restore draft');
        await target.evaluate(() => window.releaseBackupRead());
        await target.getByText(/Nothing was imported.*Finish or cancel the open editor/).waitFor();
        assert.equal(await preview.isVisible(), false);
        assert.equal(await draft.getByLabel('Name', { exact: true }).inputValue(), 'Unsaved pre-restore draft');
        await draft.getByRole('button', { name: 'Cancel', exact: true }).click();
        await draft.waitFor({ state: 'hidden' });

        // Inject future array metadata after preview, without changing revision:
        // revision checks alone cannot protect this transaction.
        await pickFile();
        await preview.getByText('Devices: 2 now → 2 after restore').waitFor();
        assert.equal(await confirm.isEnabled(), true);
        await target.evaluate(() => new Promise((resolve, reject) => {
          const open = indexedDB.open('breaker-guru');
          open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction('workspaces', 'readwrite');
            const store = tx.objectStore('workspaces');
            const read = store.get('sample');
            read.onsuccess = () => {
              read.result.breakers[0].positions.futureLayout = { projection: 'future fields' };
              store.put(read.result, 'sample');
            };
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onabort = () => reject(tx.error);
          };
          open.onerror = () => reject(open.error);
        }));
        await confirm.click();
        await preview.getByText(/Restore is blocked.*cannot replace/).waitFor();
        assert.equal(await confirm.isDisabled(), true);
        await target.reload();
        await button('Edit device: Changed by another tab · Ground floor · No room', target).waitFor();
        const [partial] = await Promise.all([
          target.waitForEvent('download'),
          button('Download partial directory backup', target).click(),
        ]);
        assert.match(partial.suggestedFilename(), /^breaker-guru-directory-partial-\d{4}-\d{2}-\d{2}\.json$/);
        const partialText = await readFile(await partial.path(), 'utf8');
        assert.equal(JSON.parse(partialText).partial, true);
        assert.doesNotMatch(partialText, /futureLayout|future fields/);
        await pickFile(Buffer.from(partialText));
        await preview.getByText(/Restore is blocked.*cannot replace/).waitFor();
        await preview.getByText(/This is a partial backup/).waitFor();
        assert.equal(await confirm.isDisabled(), true);
        await target.reload();
        await pickFile();
        await preview.getByText(/Restore is blocked.*cannot replace/).waitFor();
        assert.equal(await confirm.isDisabled(), true);
        await target.reload();
        const stillStored = await target.evaluate(() => new Promise((resolve, reject) => {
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
      } finally {
        await sourceContext.close();
        await targetContext.close();
      }
    }),

    // 6. Focused fictional fixture for location-aware labels, room/device
    // selectors, circuit device lists, unassigned room, and unique accessible actions.
    runPhase('location disambiguation across selectors, circuit lists, and actions', async () => {
      const context = await observedContext({ viewport: { width: 1280, height: 800 } });
      try {
        const page = await context.newPage();
        await seedSnapshot(page, {
          schemaVersion: 2,
          revision: 'disambig-r',
          floors: [
            { id: 'ground', name: 'Ground floor', sketch: { width: 1000, height: 750, rooms: [] } },
            { id: 'upper', name: 'Upstairs' },
          ],
          rooms: [
            { id: 'r-g-bath', floorId: 'ground', name: 'Bath' },
            { id: 'r-g-closet-b', floorId: 'ground', name: 'Closet' },
            { id: 'r-g-closet-a', floorId: 'ground', name: 'Closet' },
            { id: 'r-u-bath', floorId: 'upper', name: 'Bath' },
          ],
          breakers: [
            { id: 'b1', panelId: 'main', positions: ['1'], name: 'Lighting', panelLabel: null, amps: 15, poles: 1 },
          ],
          points: [
            { id: 'p-g-bath-1', floorId: 'ground', roomId: 'r-g-bath', name: 'Ceiling light', kind: 'Light',
              placement: { x: 0.25, y: 0.3 },
              assignment: { breakerId: 'b1', confidence: 'verified', evidence: 'Fictional check' } },
            { id: 'p-g-bath-2', floorId: 'ground', roomId: 'r-g-bath', name: 'Ceiling light', kind: 'Light',
              placement: { x: 0.55, y: 0.3 },
              assignment: { breakerId: 'b1', confidence: 'inferred', evidence: null } },
            { id: 'p-g-closet-a', floorId: 'ground', roomId: 'r-g-closet-a', name: 'Ceiling light', kind: 'Light',
              assignment: { breakerId: 'b1', confidence: 'inferred', evidence: null } },
            { id: 'p-g-closet-b', floorId: 'ground', roomId: 'r-g-closet-b', name: 'Ceiling light', kind: 'Light',
              assignment: { breakerId: 'b1', confidence: 'inferred', evidence: null } },
            { id: 'p-u-bath', floorId: 'upper', roomId: 'r-u-bath', name: 'Ceiling light', kind: 'Light',
              assignment: { breakerId: 'b1', confidence: 'inferred', evidence: null } },
            { id: 'p-g-none', floorId: 'ground', roomId: null, name: 'Ceiling light', kind: 'Light',
              assignment: { breakerId: 'b1', confidence: 'inferred', evidence: null } },
            { id: 'p-switch', floorId: 'ground', roomId: null, name: 'Hall switch', kind: 'Switch',
              switchDetails: { role: 'Single-pole', style: 'Toggle', targets: ['p-g-closet-b', 'p-u-bath', 'p-g-none'] },
              assignment: null },
          ],
        }, 7);
        await page.getByText('7 of 7 devices').waitFor();

        // Circuit device list shows floor, room (including No room), and stable disambiguators.
        const breakerCard = page.locator('#record-b1');
        assert.deepEqual(
          await breakerCard.locator('button.link').allTextContents(),
          [
            'Ceiling light · Ground floor · Bath (device 1) · Verified',
            'Ceiling light · Ground floor · Bath (device 2) · Inferred',
            'Ceiling light · Ground floor · Closet (room 1) · Inferred',
            'Ceiling light · Ground floor · Closet (room 2) · Inferred',
            'Ceiling light · Ground floor · No room · Inferred',
            'Ceiling light · Upstairs · Bath · Inferred',
          ],
        );

        // Clicking a disambiguated circuit link focuses that exact device record.
        await button('Ceiling light · Ground floor · Closet (room 2) · Inferred', breakerCard).click();
        assert.equal(await page.evaluate(() => document.activeElement.id), 'record-p-g-closet-b');

        // Accessible action names are globally unique while visible button text stays short.
        const uniqueAria = async selector => {
          const items = await page.locator(selector).evaluateAll(nodes =>
            nodes.map(node => ({ text: node.textContent.trim(), aria: node.getAttribute('aria-label') })));
          assert.ok(items.length > 0);
          const labels = items.map(item => item.aria);
          assert.equal(new Set(labels).size, labels.length, 'Unique aria-labels for ' + selector);
          return items;
        };
        const roomEditButtons = await uniqueAria('#location-list li button[aria-label^="Edit room"]');
        assert.ok(roomEditButtons.every(item => item.text === 'Edit'));
        const deviceActionButtons = await uniqueAria('#points article button.secondary');
        assert.ok(deviceActionButtons.every(item =>
          ['Edit', 'Delete', 'View details', 'Show on map', 'Mark verified…'].includes(item.text)));
        await uniqueAria('#points article input[type="checkbox"]');
        const mapActionButtons = await uniqueAria('#map-device-lists button.secondary');
        assert.ok(mapActionButtons.every(item =>
          ['Inspect', 'Device details', 'Edit record', 'Place pin', 'Move pin'].includes(item.text)));
        await uniqueAria('#map-pins button.map-pin');

        // Room filter uses stable location-aware labels across and within floors.
        await filterSummary(page).click();
        assert.deepEqual(
          await page.locator('#filter-room option').allTextContents(),
          [
            'Any room',
            'No room',
            'Bath · Ground floor',
            'Closet · Ground floor (room 1)',
            'Closet · Ground floor (room 2)',
            'Bath · Upstairs',
          ],
        );
        await combobox('Filter by floor', page).selectOption({ label: 'Ground floor' });
        assert.deepEqual(
          await page.locator('#filter-room option').allTextContents(),
          [
            'Any room',
            'No room',
            'Bath · Ground floor',
            'Closet · Ground floor (room 1)',
            'Closet · Ground floor (room 2)',
          ],
        );
        await combobox('Filter by room', page).selectOption({ label: 'Closet · Ground floor (room 2)' });
        await page.getByText('1 of 7 devices').waitFor();
        assert.deepEqual(
          await page.locator('#points article').evaluateAll(cards => cards.map(card => card.id)),
          ['record-p-g-closet-b'],
        );
        await combobox('Filter by room', page).selectOption({ label: 'No room' });
        await page.getByText('2 of 7 devices').waitFor();
        await button('Clear filters', page).click();

        // Device entry room selector uses stable location-aware labels and preserves literal data/IDs.
        await button('Edit device: Ceiling light · Ground floor · Closet (room 2)', page).click();
        assert.equal(await page.getByLabel('Name', { exact: true }).inputValue(), 'Ceiling light');
        assert.deepEqual(
          await page.locator('#room option').allTextContents(),
          [
            'No room',
            'Bath · Ground floor',
            'Closet · Ground floor (room 1)',
            'Closet · Ground floor (room 2)',
            'New room…',
          ],
        );
        assert.equal(await page.locator('#room').inputValue(), 'r-g-closet-b');
        await combobox('Floor', page).selectOption({ label: 'Upstairs' });
        assert.deepEqual(
          await page.locator('#room option').allTextContents(),
          ['No room', 'Bath · Upstairs', 'New room…'],
        );
        await button('Cancel', page).click();

        // Room edit action opens the exact duplicate room with its literal name unchanged.
        await button('Edit room: Closet (room 2) on Ground floor', page).click();
        assert.equal(await page.getByLabel('Name', { exact: true }).inputValue(), 'Closet');
        await button('Cancel', page).click();

        // Switch details and target picker disambiguate same-named targets across and within floors.
        await button('View details: Hall switch · Ground floor · No room', page).click();
        const detail = page.locator('#device-detail');
        await detail.getByRole('button', { name: 'View controlled device: Ceiling light · Ground floor · Closet (room 2)', exact: true }).waitFor();
        await detail.getByRole('button', { name: 'View controlled device: Ceiling light · Ground floor · No room', exact: true }).waitFor();
        await detail.getByRole('button', { name: 'View controlled device: Ceiling light · Upstairs · Bath', exact: true }).waitFor();
        await button('Manage switch controls', page).click();
        const swDialog = page.getByRole('dialog', { name: 'Switch controls: Hall switch' });
        assert.deepEqual(
          await swDialog.locator('#switch-target-list legend').allTextContents(),
          [
            'Ground floor · No room',
            'Ground floor · Bath',
            'Ground floor · Closet (room 1)',
            'Ground floor · Closet (room 2)',
            'Upstairs · Bath',
          ],
        );
        const targetNames = await swDialog.locator('#switch-target-list input[type="checkbox"]')
          .evaluateAll(inputs => inputs.map(input => input.getAttribute('aria-label')));
        assert.equal(new Set(targetNames).size, targetNames.length);
        assert.ok(targetNames.includes('Ceiling light · Ground floor · Bath (device 1) · Light'));
        assert.ok(targetNames.includes('Ceiling light · Ground floor · Bath (device 2) · Light'));
        assert.ok(targetNames.includes('Ceiling light · Ground floor · Closet (room 2) · Light'));
        assert.ok(targetNames.includes('Ceiling light · Ground floor · No room · Light'));
        await button('Cancel', page).click();

        // Main panel location & map-pin workflow with duplicate same-named rooms on the same floor.
        await button('Configure main panel', page).click();
        const panelDialog = page.getByRole('dialog', { name: 'Configure main panel', exact: true });
        await panelDialog.getByRole('combobox', { name: 'Panel room' }).selectOption({ label: 'Closet · Ground floor (room 2)' });
        await button('Save panel settings', panelDialog).click();
        await panelDialog.waitFor({ state: 'hidden' });
        await page.locator('#panel-settings-summary').getByText('Panel room: Closet · Ground floor (room 2)').waitFor();
        await button('Place panel on map', page).click();
        await page.getByRole('group', { name: 'Edit pin location: Main panel' }).waitFor();
        await page.locator('#map-panel-summary').getByText('Main panel · Closet (room 2) · Not on plan').waitFor();
        await page.locator('#pin-x').fill('70');
        await page.locator('#pin-y').fill('60');
        await button('Save pin location', page).click();
        const panelPinBtn = button('Main panel pin · Closet (room 2)', page);
        await panelPinBtn.waitFor();
        assert.equal(await panelPinBtn.innerText(), 'Panel');
        await page.locator('#map-panel-summary').getByText('Main panel · Closet (room 2) · Placed').waitFor();
        await panelPinBtn.click();
        await page.locator('#map-status').getByText('Main panel · Closet (room 2).', { exact: true }).waitFor();
        // Device pins and panel pin all retain unique accessible names together.
        await uniqueAria('#map-pins button.map-pin');
        // Switching to the other same-named Closet on the same floor warns and clears the panel pin.
        await button('Configure main panel', page).click();
        await panelDialog.getByRole('combobox', { name: 'Panel room' }).selectOption({ label: 'Closet · Ground floor (room 1)' });
        await panelDialog.locator('#panel-settings-preview').getByText(/Changing the room clears the panel pin/).waitFor();
        await button('Save panel settings', panelDialog).click();
        await panelDialog.waitFor({ state: 'hidden' });
        await page.locator('#panel-settings-summary').getByText('Panel room: Closet · Ground floor (room 1)').waitFor();
        await page.locator('#map-panel-summary').getByText('Main panel · Closet (room 1) · Not on plan').waitFor();
        assert.equal(await page.locator('.panel-pin').count(), 0);

        // Stored identifiers and literal names remain untouched in IndexedDB.
        const stored = await page.evaluate(() => new Promise((resolve, reject) => {
          const open = indexedDB.open('breaker-guru');
          open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction('workspaces');
            const req = tx.objectStore('workspaces').get('sample');
            tx.oncomplete = () => { db.close(); resolve(req.result); };
            tx.onabort = () => reject(tx.error);
          };
          open.onerror = () => reject(open.error);
        }));
        assert.deepEqual(stored.rooms.map(r => [r.id, r.name]), [
          ['r-g-bath', 'Bath'],
          ['r-g-closet-b', 'Closet'],
          ['r-g-closet-a', 'Closet'],
          ['r-u-bath', 'Bath'],
        ]);
        assert.equal(stored.points.find(p => p.id === 'p-g-closet-b').name, 'Ceiling light');
        assert.equal(stored.points.find(p => p.id === 'p-g-none').roomId, null);
        assert.deepEqual(stored.panelSettings, { roomId: 'r-g-closet-a', slotCount: null });
      } finally {
        await context.close();
      }
    }),

    // Map pin confidence states, 44px interactive target vs reduced visual marker,
    // independent keyboard focus, and live computed contrast on narrow layout.
    runPhase('map pin confidence, target dimensions, focus, and contrast', async () => {
      const context = await observedContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
      try {
        const page = await context.newPage();
        await seedSnapshot(page, {
          schemaVersion: 2, revision: 'pin-contrast-r1',
          floors: [
            {
              id: 'sketch-f', name: 'Ground floor',
              sketch: {
                width: 1000, height: 750,
                rooms: [
                  { roomId: 'r-utility', x: 60, y: 80, width: 220, height: 200 },
                  { roomId: 'r-c1', x: 290, y: 80, width: 240, height: 260 },
                  { roomId: 'r-c2', x: 540, y: 80, width: 240, height: 260 },
                  { roomId: 'r-hall', x: 290, y: 380, width: 420, height: 260 },
                ],
              },
            },
            { id: 'photo-f', name: 'Basement' },
          ],
          rooms: [
            { id: 'r-utility', floorId: 'sketch-f', name: 'Utility' },
            { id: 'r-c1', floorId: 'sketch-f', name: 'Closet' },
            { id: 'r-c2', floorId: 'sketch-f', name: 'Closet' },
            { id: 'r-hall', floorId: 'sketch-f', name: 'Hall' },
          ],
          breakers: [
            { id: 'b1', panelId: 'main', positions: ['1'], name: 'Bench circuit', panelLabel: null, amps: 20, poles: 1 },
          ],
          panelSettings: { roomId: 'r-utility', slotCount: null, placement: { x: 0.22, y: 0.3 } },
          points: [
            {
              id: 'p-verified', floorId: 'sketch-f', roomId: 'r-c1', name: 'Bench outlet', kind: 'Outlet',
              assignment: { breakerId: 'b1', confidence: 'verified', evidence: 'Fictional check' },
              placement: { x: 0.42, y: 0.3 },
            },
            {
              id: 'p-inferred', floorId: 'sketch-f', roomId: 'r-c2', name: 'Bench outlet', kind: 'Light',
              assignment: { breakerId: 'b1', confidence: 'inferred', evidence: null },
              placement: { x: 0.565, y: 0.3 },
            },
            {
              id: 'p-unassigned', floorId: 'sketch-f', roomId: 'r-hall', name: 'Hall switch', kind: 'Switch',
              assignment: null,
              placement: { x: 0.5, y: 0.72 },
            },
            {
              id: 'p-edge', floorId: 'photo-f', roomId: null, name: 'Corner sensor', kind: 'Other',
              assignment: null,
              placement: { x: 0, y: 0.5 },
            },
            {
              id: 'p-photo', floorId: 'photo-f', roomId: null, name: 'Sump plug', kind: 'Hardwired equipment',
              assignment: { breakerId: 'b1', confidence: 'verified', evidence: 'Fictional photo check' },
              placement: { x: 0.5, y: 0.5 },
            },
          ],
        }, 7, { 'photo-f': { bytes: [...png], type: 'image/png', width: 96, height: 60 } });

        await button('Sump plug · Basement · No room pin · Hardwired equipment · Verified', page).waitFor();
        await combobox('View floor plan', page).selectOption({ label: 'Ground floor' });
        const panelPin = button('Main panel pin · Utility', page);
        const verifiedPin = button('Bench outlet · Ground floor · Closet (room 1) pin · Outlet · Verified', page);
        const inferredPin = button('Bench outlet · Ground floor · Closet (room 2) pin · Light · Inferred', page);
        const unassignedPin = button('Hall switch · Ground floor · Hall pin · Switch · Unassigned', page);
        await verifiedPin.waitFor();
        await inferredPin.waitFor();
        await unassignedPin.waitFor();
        await panelPin.waitFor();
        assert.equal(await panelPin.innerText(), 'Panel');

        // Narrow viewport layout stays free of horizontal overflow, including the visual pin key.
        const layoutFit = await page.evaluate(() => {
          const legend = document.querySelector('.pin-legend');
          return {
            pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
            legendOverflow: legend.scrollWidth > legend.clientWidth + 1,
            keyItems: document.querySelectorAll('.pin-key li').length,
          };
        });
        assert.equal(layoutFit.pageOverflow, false);
        assert.equal(layoutFit.legendOverflow, false);
        assert.equal(layoutFit.keyItems, 4);

        // Preserve >= 44px interactive button targets while reducing inner visual markers,
        // and distinguish verified, inferred, unassigned, and panel markers beyond color.
        const readPinMetrics = locator => locator.evaluate(btn => {
          const marker = btn.querySelector('.pin-marker');
          const after = getComputedStyle(marker, '::after');
          const btnRect = btn.getBoundingClientRect();
          const markerRect = marker.getBoundingClientRect();
          const btnStyle = getComputedStyle(btn);
          const markerStyle = getComputedStyle(marker);
          const name = btn.querySelector('.pin-name');
          const nameStyle = name ? getComputedStyle(name) : null;
          return {
            confidence: btn.dataset.confidence ?? null,
            disabled: btn.disabled,
            pressed: btn.getAttribute('aria-pressed'),
            description: btn.getAttribute('aria-description'),
            focusVisible: btn.matches(':focus-visible'),
            btnOpacity: parseFloat(btnStyle.opacity),
            markerOpacity: parseFloat(markerStyle.opacity),
            btnWidth: btnRect.width,
            btnHeight: btnRect.height,
            markerWidth: markerRect.width,
            markerHeight: markerRect.height,
            centerDx: Math.abs((btnRect.left + btnRect.width / 2) - (markerRect.left + markerRect.width / 2)),
            centerDy: Math.abs((btnRect.top + btnRect.height / 2) - (markerRect.top + markerRect.height / 2)),
            btnBg: btnStyle.backgroundColor,
            btnOutlineStyle: btnStyle.outlineStyle,
            btnOutlineWidth: parseFloat(btnStyle.outlineWidth),
            btnOutlineColor: btnStyle.outlineColor,
            btnBoxShadow: btnStyle.boxShadow,
            markerText: marker.textContent.trim(),
            markerBg: markerStyle.backgroundColor,
            markerColor: markerStyle.color,
            markerBorderStyle: markerStyle.borderTopStyle,
            markerBorderWidth: parseFloat(markerStyle.borderTopWidth),
            markerBorderColor: markerStyle.borderTopColor,
            markerBorderRadius: parseFloat(markerStyle.borderTopLeftRadius),
            markerOutlineStyle: markerStyle.outlineStyle,
            markerOutlineWidth: parseFloat(markerStyle.outlineWidth),
            markerBoxShadow: markerStyle.boxShadow,
            circuitDotContent: after.content,
            circuitDotWidth: parseFloat(after.width) || 0,
            nameBg: nameStyle?.backgroundColor ?? null,
            nameColor: nameStyle?.color ?? null,
          };
        });

        const [mPanel, mVerified, mInferred, mUnassigned] = await Promise.all([
          readPinMetrics(panelPin),
          readPinMetrics(verifiedPin),
          readPinMetrics(inferredPin),
          readPinMetrics(unassignedPin),
        ]);

        for (const m of [mVerified, mInferred, mUnassigned]) {
          assert.ok(m.btnWidth >= 44 && m.btnHeight >= 44, 'Device pin target >= 44px');
          assert.ok(m.markerWidth <= 32 && m.markerHeight <= 32, 'Device visual marker reduced below 44px');
          assert.ok(m.centerDx <= 1 && m.centerDy <= 1, 'Visual marker centered in interactive button');
          assert.equal(m.btnBg, 'rgba(0, 0, 0, 0)', 'Outer hit button stays transparent');
        }
        assert.ok(mPanel.btnWidth >= 56 && mPanel.btnHeight >= 44, 'Panel pin target >= 56x44px');
        assert.ok(mPanel.markerHeight < 44 && mPanel.markerWidth > mPanel.markerHeight * 1.5, 'Panel visual marker is a compact wide rectangle');
        assert.ok(mPanel.centerDx <= 1 && mPanel.centerDy <= 1, 'Panel visual marker centered in interactive button');

        // Distinct non-color cues across all three device confidence states.
        assert.equal(mVerified.confidence, 'verified');
        assert.equal(mInferred.confidence, 'inferred');
        assert.equal(mUnassigned.confidence, 'unassigned');
        assert.deepEqual(
          [mVerified.markerBorderStyle, mInferred.markerBorderStyle, mUnassigned.markerBorderStyle],
          ['solid', 'dashed', 'dotted'],
        );
        assert.deepEqual(
          [mVerified.markerText, mInferred.markerText, mUnassigned.markerText, mPanel.markerText],
          ['O✓', 'L~', 'S–', 'Panel'],
        );
        assert.ok(mVerified.markerBorderRadius >= 14 && mUnassigned.markerBorderRadius >= 14, 'Verified and unassigned markers are circular');
        assert.ok(mInferred.markerBorderRadius < 10, 'Inferred marker uses a distinct rounded-square shape');
        assert.equal(new Set([mVerified.markerBg, mInferred.markerBg, mUnassigned.markerBg, mPanel.markerBg]).size, 4);

        // Neighboring markers: transparent 44px hit overlays must never steal hover previews
        // or taps/clicks inside a neighbor's visibly distinct 28px device marker or panel marker.
        const readNeighborGeometry = async () => {
          await page.locator('#map-viewport').scrollIntoViewIfNeeded();
          return page.evaluate(() => {
            const panel = document.querySelector('#map-pins .panel-pin');
            const verified = document.querySelector('#map-pins .pin-verified');
            const inferred = document.querySelector('#map-pins .pin-inferred');
            const pr = panel.querySelector('.pin-marker').getBoundingClientRect();
            const vr = verified.querySelector('.pin-marker').getBoundingClientRect();
            const ir = inferred.querySelector('.pin-marker').getBoundingClientRect();
            const vb = verified.getBoundingClientRect();
            const ib = inferred.getBoundingClientRect();
            const vcx = vr.left + vr.width / 2;
            const vcy = vr.top + vr.height / 2;
            const icx = ir.left + ir.width / 2;
            const icy = ir.top + ir.height / 2;
            return {
              deviceCenterGap: icx - vcx,
              // Verify later button's transparent 44px box actually overlaps earlier visible marker.
              inferredOverlayCoversVerifiedRight: ib.left < vr.right && ir.left > vr.right,
              verifiedOverlayCoversPanelRight: vb.left < pr.right && vr.left > pr.right,
              verifiedRightTap: { x: vcx + 11, y: vcy },
              inferredLeftTap: { x: icx - 11, y: icy },
              panelRightTap: { x: pr.right - 2, y: pr.top + pr.height / 2 },
            };
          });
        };
        let neighborGeometry = await readNeighborGeometry();
        assert.ok(neighborGeometry.deviceCenterGap >= 28 && neighborGeometry.deviceCenterGap <= 36,
          'Neighboring devices placed ~32px apart, got ' + neighborGeometry.deviceCenterGap);
        assert.equal(neighborGeometry.inferredOverlayCoversVerifiedRight, true,
          'Test fixture exercises transparent overlay covering neighbor visible marker');
        assert.equal(neighborGeometry.verifiedOverlayCoversPanelRight, true,
          'Test fixture exercises device transparent overlay covering panel visible marker');

        // Mouse hover 11px right of verified center (inside visible verified marker, under inferred's
        // transparent 44px box) must preview verified's name/enlargement and match the pin clicked there.
        await page.mouse.move(neighborGeometry.verifiedRightTap.x, neighborGeometry.verifiedRightTap.y);
        assert.equal(await verifiedPin.evaluate(el => el.classList.contains('pin-hovered')), true);
        assert.equal(await inferredPin.evaluate(el => el.classList.contains('pin-hovered')), false);
        assert.equal(await verifiedPin.locator('.pin-name').isVisible(), true);
        assert.equal(await inferredPin.locator('.pin-name').isVisible(), false);
        const hoveredName = await verifiedPin.locator('.pin-name').textContent();
        await page.mouse.click(neighborGeometry.verifiedRightTap.x, neighborGeometry.verifiedRightTap.y);
        assert.equal(await verifiedPin.getAttribute('aria-pressed'), 'true');
        assert.equal(await inferredPin.getAttribute('aria-pressed'), 'false');
        assert.ok((await page.locator('#map-selection').textContent()).includes('Selected: ' + hoveredName));
        // Rerender on click clears stale hover; hovering panel's right edge under verified's 44px box
        // previews panel (not verified), and leaving the map viewport clears hover cleanly.
        assert.equal(await page.locator('#map-pins .pin-hovered').count(), 0);
        await button('Clear map selection', page).click();
        neighborGeometry = await readNeighborGeometry();
        await page.mouse.move(neighborGeometry.panelRightTap.x, neighborGeometry.panelRightTap.y);
        assert.equal(await panelPin.evaluate(el => el.classList.contains('pin-hovered')), true);
        assert.equal(await verifiedPin.evaluate(el => el.classList.contains('pin-hovered')), false);
        assert.equal(await verifiedPin.locator('.pin-name').isVisible(), false);
        await page.mouse.move(1, 1);
        assert.equal(await page.locator('#map-pins .pin-hovered').count(), 0);

        // Tap 11px right of verified center (inside visible verified marker, under inferred's transparent 44px box).
        await page.touchscreen.tap(neighborGeometry.verifiedRightTap.x, neighborGeometry.verifiedRightTap.y);
        assert.equal(await verifiedPin.getAttribute('aria-pressed'), 'true');
        assert.equal(await inferredPin.getAttribute('aria-pressed'), 'false');
        assert.equal(await page.locator('#map-pins .pin-hovered').count(), 0);

        // Click 11px left of inferred center (inside visible inferred marker).
        await page.mouse.click(neighborGeometry.inferredLeftTap.x, neighborGeometry.inferredLeftTap.y);
        assert.equal(await inferredPin.getAttribute('aria-pressed'), 'true');
        assert.equal(await verifiedPin.getAttribute('aria-pressed'), 'false');

        // Tap inside the visible right edge of the panel marker (under verified's transparent 44px box).
        await page.touchscreen.tap(neighborGeometry.panelRightTap.x, neighborGeometry.panelRightTap.y);
        await page.locator('#map-status').getByText('Main panel · Utility.', { exact: true }).waitFor();

        // Hovering verified then moving keyboard focus to inferred clears stale mouse hover while showing focused name.
        await button('Clear map selection', page).click();
        neighborGeometry = await readNeighborGeometry();
        await page.mouse.move(neighborGeometry.verifiedRightTap.x, neighborGeometry.verifiedRightTap.y);
        assert.equal(await verifiedPin.evaluate(el => el.classList.contains('pin-hovered')), true);
        await page.locator('#map-viewport').focus();
        for (let step = 0; step < 12; step++) {
          await page.keyboard.press('Tab');
          if (await inferredPin.evaluate(el => document.activeElement === el)) break;
        }
        assert.equal(await verifiedPin.evaluate(el => el.classList.contains('pin-hovered')), false);
        assert.equal(await inferredPin.locator('.pin-name').isVisible(), true);
        await page.mouse.move(1, 1);

        // Press, drag, and release on the sketch surface must not keep hover suppressed afterward.
        await page.locator('#map-viewport').focus();
        const sketchBox = await page.locator('#saved-sketch').boundingBox();
        await page.mouse.move(sketchBox.x + 12, sketchBox.y + 12);
        await page.mouse.down();
        await page.mouse.move(sketchBox.x + 32, sketchBox.y + 24, { steps: 3 });
        assert.equal(await page.locator('#map-pins .pin-hovered').count(), 0);
        await page.mouse.up();
        neighborGeometry = await readNeighborGeometry();
        await page.mouse.move(neighborGeometry.verifiedRightTap.x, neighborGeometry.verifiedRightTap.y);
        assert.equal(await verifiedPin.evaluate(el => el.classList.contains('pin-hovered')), true);
        assert.equal(await verifiedPin.locator('.pin-name').isVisible(), true);
        await page.mouse.move(1, 1);

        // Clicking the transparent outer edge of an isolated 44px hit box (outside the 28px marker) still activates it.
        await unassignedPin.click({ position: { x: 3, y: 22 } });
        assert.equal(await unassignedPin.getAttribute('aria-pressed'), 'true');
        await button('Clear map selection', page).click();

        // Tab through map pins with real keyboard navigation and verify independent visible keyboard focus
        // on panel pin, unselected pin, selected-only pin, on-circuit pin, and selected+circuit pin.
        const tabTo = async target => {
          await page.locator('#map-viewport').focus();
          for (let step = 0; step < 12; step++) {
            await page.keyboard.press('Tab');
            if (await target.evaluate(el => document.activeElement === el)) return;
          }
          throw new Error('Could not reach target pin via Tab');
        };

        await tabTo(panelPin);
        const focusedPanel = await readPinMetrics(panelPin);
        assert.equal(focusedPanel.focusVisible, true);
        assert.equal(focusedPanel.btnOutlineStyle, 'solid');
        assert.ok(focusedPanel.btnOutlineWidth >= 3);
        assert.equal(focusedPanel.btnOutlineColor, 'rgb(11, 61, 145)');
        assert.ok(focusedPanel.btnBoxShadow.includes('rgb(255, 255, 255)'));
        // Keyboard activation on panel retains the focused panel pin.
        await page.keyboard.press('Enter');
        await page.locator('#map-status').getByText('Main panel · Utility.', { exact: true }).waitFor();

        await tabTo(unassignedPin);
        const focusedUnselected = await readPinMetrics(unassignedPin);
        assert.equal(focusedUnselected.focusVisible, true);
        assert.equal(focusedUnselected.btnOutlineStyle, 'solid');
        assert.ok(focusedUnselected.btnOutlineWidth >= 3);
        assert.equal(focusedUnselected.btnOutlineColor, 'rgb(11, 61, 145)');

        // Select unassigned pin via keyboard: retains confidence cues AND independent focus ring.
        await page.keyboard.press('Enter');
        const selectedUnassigned = await readPinMetrics(unassignedPin);
        assert.equal(selectedUnassigned.pressed, 'true');
        assert.equal(selectedUnassigned.focusVisible, true);
        assert.equal(selectedUnassigned.markerBorderStyle, 'dotted');
        assert.equal(selectedUnassigned.markerBg, 'rgb(255, 255, 255)');
        assert.ok(selectedUnassigned.markerBoxShadow.includes('rgb(140, 45, 12)'));
        assert.equal(selectedUnassigned.btnOutlineStyle, focusedUnselected.btnOutlineStyle);
        assert.equal(selectedUnassigned.btnOutlineWidth, focusedUnselected.btnOutlineWidth);
        assert.equal(selectedUnassigned.btnOutlineColor, focusedUnselected.btnOutlineColor);

        // Select verified pin on shared circuit b1 via keyboard: verified cues, selected ring,
        // circuit ring + dot, AND independent keyboard focus ring all stay visible simultaneously.
        await tabTo(verifiedPin);
        await page.keyboard.press('Enter');
        const selectedCircuitVerified = await readPinMetrics(verifiedPin);
        assert.equal(selectedCircuitVerified.pressed, 'true');
        assert.equal(selectedCircuitVerified.description, 'On selected circuit');
        assert.equal(selectedCircuitVerified.focusVisible, true);
        assert.equal(selectedCircuitVerified.markerBg, 'rgb(20, 87, 47)');
        assert.equal(selectedCircuitVerified.markerBorderStyle, 'solid');
        assert.equal(selectedCircuitVerified.markerText, 'O✓');
        assert.ok(selectedCircuitVerified.markerBoxShadow.includes('rgb(140, 45, 12)'), 'Selected ring present');
        assert.ok(selectedCircuitVerified.markerBoxShadow.includes('rgb(11, 82, 107)'), 'Circuit ring present');
        assert.ok(selectedCircuitVerified.circuitDotContent !== 'none' && selectedCircuitVerified.circuitDotWidth >= 8, 'Non-color circuit dot rendered');
        assert.equal(selectedCircuitVerified.btnOutlineStyle, 'solid');
        assert.ok(selectedCircuitVerified.btnOutlineWidth >= 3);
        assert.equal(selectedCircuitVerified.btnOutlineColor, 'rgb(11, 61, 145)');

        // Inferred pin on the same selected circuit retains dashed/square cues plus circuit ring & focus,
        // and keyboard activation selects inferred without jumping to its neighbor.
        await tabTo(inferredPin);
        const focusedCircuitInferred = await readPinMetrics(inferredPin);
        assert.equal(focusedCircuitInferred.pressed, 'false');
        assert.equal(focusedCircuitInferred.description, 'On selected circuit');
        assert.equal(focusedCircuitInferred.focusVisible, true);
        assert.equal(focusedCircuitInferred.markerBorderStyle, 'dashed');
        assert.equal(focusedCircuitInferred.markerBg, 'rgb(255, 243, 217)');
        assert.ok(focusedCircuitInferred.markerBoxShadow.includes('rgb(11, 82, 107)'));
        assert.ok(focusedCircuitInferred.circuitDotContent !== 'none' && focusedCircuitInferred.circuitDotWidth >= 8);
        assert.equal(focusedCircuitInferred.btnOutlineStyle, 'solid');
        assert.equal(focusedCircuitInferred.btnOutlineColor, 'rgb(11, 61, 145)');

        // Forced-colors mode: selection stays visible via marker outline/border independent of keyboard focus.
        await page.emulateMedia({ forcedColors: 'active' });
        const [fcSelected, fcUnassigned, fcFocusedInferred] = await Promise.all([
          readPinMetrics(verifiedPin),
          readPinMetrics(unassignedPin),
          readPinMetrics(inferredPin),
        ]);
        assert.ok(fcSelected.markerOutlineStyle !== 'none' && fcSelected.markerOutlineWidth >= 3,
          'Selected marker keeps visible outline in forced-colors mode');
        assert.ok(fcSelected.markerBorderWidth >= 3, 'Selected marker strengthens border in forced-colors mode');
        assert.equal(fcUnassigned.markerOutlineStyle, 'none', 'Unselected non-circuit marker has no selection outline');
        assert.equal(fcFocusedInferred.btnOutlineStyle, 'solid', 'Keyboard focus remains visible on outer button in forced-colors mode');
        assert.ok(fcFocusedInferred.btnOutlineWidth >= 3);
        assert.ok(fcFocusedInferred.markerOutlineStyle !== 'none', 'On-circuit marker keeps dashed outline in forced-colors mode');
        await page.emulateMedia({ forcedColors: 'none' });

        // 200% default browser font size: markers scale with text without overflowing or colliding with circuit dot.
        await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
        const enlargedCheck = await page.evaluate(() => {
          const markers = [...document.querySelectorAll('#map-pins .pin-marker, .pin-key-sample')].map(el => {
            const rect = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            const range = document.createRange();
            range.selectNodeContents(el);
            const textRect = range.getBoundingClientRect();
            const innerLeft = rect.left + parseFloat(cs.borderLeftWidth);
            const innerRight = rect.right - parseFloat(cs.borderRightWidth);
            const innerTop = rect.top + parseFloat(cs.borderTopWidth);
            const innerBottom = rect.bottom - parseFloat(cs.borderBottomWidth);
            return {
              text: el.textContent.trim(),
              overflowX: textRect.left < innerLeft - 0.5 || textRect.right > innerRight + 0.5,
              overflowY: textRect.top < innerTop - 0.5 || textRect.bottom > innerBottom + 0.5,
              width: rect.width,
              height: rect.height,
              textWidth: textRect.width,
            };
          });
          const pins = [...document.querySelectorAll('#map-pins button.map-pin')].map(btn => {
            const br = btn.getBoundingClientRect();
            const mr = btn.querySelector('.pin-marker').getBoundingClientRect();
            return {
              btnWidth: br.width, btnHeight: br.height,
              markerSmaller: mr.width < br.width && mr.height < br.height,
            };
          });
          // Verify rendered text glyph box inside circuit marker does not collide with the ::after circuit dot.
          const circuitMarker = document.querySelector('#map-pins .pin-verified.circuit-pin .pin-marker');
          const mRect = circuitMarker.getBoundingClientRect();
          const after = getComputedStyle(circuitMarker, '::after');
          const dotW = parseFloat(after.width);
          const dotH = parseFloat(after.height);
          const dotTop = mRect.top + parseFloat(after.top);
          const dotLeft = mRect.right - parseFloat(after.right) - dotW;
          const range = document.createRange();
          range.selectNodeContents(circuitMarker);
          const textRect = range.getBoundingClientRect();
          const overlapsDot = !(
            textRect.right <= dotLeft ||
            textRect.left >= dotLeft + dotW ||
            textRect.bottom <= dotTop ||
            textRect.top >= dotTop + dotH
          );
          return { markers, pins, overlapsDot };
        });
        for (const item of enlargedCheck.markers) {
          assert.equal(item.overflowX, false, 'No horizontal text overflow at 200% font size for ' + item.text);
          assert.equal(item.overflowY, false, 'No vertical text overflow at 200% font size for ' + item.text);
        }
        for (const p of enlargedCheck.pins) {
          assert.ok(p.btnWidth >= 44 && p.btnHeight >= 44);
          assert.equal(p.markerSmaller, true);
        }
        assert.equal(enlargedCheck.overlapsDot, false, 'Circuit marker text stays clear of circuit dot at 200% font size');
        await page.evaluate(() => { document.documentElement.style.fontSize = ''; });

        // Measure actual WCAG 2.1 contrast ratios on ENABLED markers (opacity === 1), rings, and map controls.
        await page.getByRole('checkbox', { name: 'Show device names on the map' }).check();
        const enabledContrast = await page.evaluate(focusOutlineColor => {
          const parseRgba = value => {
            const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/.exec(value);
            if (!m) throw new Error('Unparsed color: ' + value);
            return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
          };
          const composite = (fg, bg) => {
            const a = fg[3];
            return [
              fg[0] * a + bg[0] * (1 - a),
              fg[1] * a + bg[1] * (1 - a),
              fg[2] * a + bg[2] * (1 - a),
              1,
            ];
          };
          const luminance = rgb => {
            const [r, g, b] = rgb.slice(0, 3).map(v => {
              const c = v / 255;
              return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          const contrast = (c1, c2) => {
            const [l1, l2] = [luminance(c1), luminance(c2)].sort((a, b) => b - a);
            return Number(((l1 + 0.05) / (l2 + 0.05)).toFixed(2));
          };
          const shadowColors = shadow => [...shadow.matchAll(/rgba?\([^)]+\)/g)].map(m => parseRgba(m[0]));

          const pinNodes = [...document.querySelectorAll('#map-pins button.map-pin')];
          const allEnabledOpaque = pinNodes.every(btn =>
            !btn.disabled &&
            parseFloat(getComputedStyle(btn).opacity) === 1 &&
            parseFloat(getComputedStyle(btn.querySelector('.pin-marker')).opacity) === 1);

          const white = [255, 255, 255, 1];
          const darkPhoto = [16, 24, 32, 1];
          const sketchBg = parseRgba(getComputedStyle(document.querySelector('#saved-sketch')).backgroundColor);
          const roomBg = composite(parseRgba(getComputedStyle(document.querySelector('.sketch-room')).backgroundColor), sketchBg);
          const viewportBg = parseRgba(getComputedStyle(document.querySelector('#map-viewport')).backgroundColor);

          const verifiedMarker = getComputedStyle(document.querySelector('#map-pins .pin-verified .pin-marker'));
          const inferredMarker = getComputedStyle(document.querySelector('#map-pins .pin-inferred .pin-marker'));
          const unassignedMarker = getComputedStyle(document.querySelector('#map-pins .pin-unassigned .pin-marker'));
          const panelMarker = getComputedStyle(document.querySelector('#map-pins .panel-pin .pin-marker'));
          const selectedName = getComputedStyle(document.querySelector('.map-pin[aria-pressed="true"] .pin-name'));
          const defaultName = getComputedStyle(document.querySelector('.map-pin[aria-pressed="false"] .pin-name'));

          const verifiedShadows = shadowColors(verifiedMarker.boxShadow);
          const selectedRing = verifiedShadows.find(c => c[0] > 100 && c[1] < 80);
          const circuitRing = verifiedShadows.find(c => c[0] < 30 && c[2] > 90);
          const whiteHalo = verifiedShadows.find(c => c[0] === 255 && c[1] === 255 && c[2] === 255);

          const viewportBorder = parseRgba(getComputedStyle(document.querySelector('#map-viewport')).borderTopColor);
          const sketchOutline = parseRgba(getComputedStyle(document.querySelector('#saved-sketch')).outlineColor);
          const selectBorder = parseRgba(getComputedStyle(document.querySelector('#plan-floor')).borderTopColor);

          return {
            allEnabledOpaque,
            text: {
              verified: contrast(parseRgba(verifiedMarker.color), parseRgba(verifiedMarker.backgroundColor)),
              inferred: contrast(parseRgba(inferredMarker.color), parseRgba(inferredMarker.backgroundColor)),
              unassigned: contrast(parseRgba(unassignedMarker.color), parseRgba(unassignedMarker.backgroundColor)),
              panel: contrast(parseRgba(panelMarker.color), parseRgba(panelMarker.backgroundColor)),
              selectedName: contrast(parseRgba(selectedName.color), parseRgba(selectedName.backgroundColor)),
              defaultName: contrast(parseRgba(defaultName.color), parseRgba(defaultName.backgroundColor)),
            },
            nonText: {
              verifiedBorderVsRoom: contrast(parseRgba(verifiedMarker.borderTopColor), roomBg),
              inferredBorderVsFill: contrast(parseRgba(inferredMarker.borderTopColor), parseRgba(inferredMarker.backgroundColor)),
              inferredBorderVsRoom: contrast(parseRgba(inferredMarker.borderTopColor), roomBg),
              unassignedBorderVsFill: contrast(parseRgba(unassignedMarker.borderTopColor), parseRgba(unassignedMarker.backgroundColor)),
              unassignedBorderVsRoom: contrast(parseRgba(unassignedMarker.borderTopColor), roomBg),
              panelBorderVsFill: contrast(parseRgba(panelMarker.borderTopColor), parseRgba(panelMarker.backgroundColor)),
              panelBorderVsRoom: contrast(parseRgba(panelMarker.borderTopColor), roomBg),
              selectedRingVsRoom: contrast(selectedRing, roomBg),
              selectedRingVsWhiteHalo: contrast(selectedRing, whiteHalo),
              circuitRingVsRoom: contrast(circuitRing, roomBg),
              circuitRingVsWhiteHalo: contrast(circuitRing, whiteHalo),
              whiteHaloVsDarkPhoto: contrast(whiteHalo, darkPhoto),
              focusRingVsRoom: contrast(parseRgba(focusOutlineColor), roomBg),
              focusRingVsWhiteHalo: contrast(parseRgba(focusOutlineColor), white),
              viewportBorderVsWhite: contrast(viewportBorder, white),
              viewportBorderVsViewport: contrast(viewportBorder, viewportBg),
              sketchOutlineVsSketch: contrast(sketchOutline, sketchBg),
              selectBorderVsWhite: contrast(selectBorder, white),
            },
          };
        }, focusedCircuitInferred.btnOutlineColor);

        assert.equal(enabledContrast.allEnabledOpaque, true, 'All measured map pins are enabled at full opacity');
        for (const [label, ratio] of Object.entries(enabledContrast.text)) {
          assert.ok(ratio >= 4.5, 'Enabled text contrast ' + label + ' expected >= 4.5, got ' + ratio);
        }
        for (const [label, ratio] of Object.entries(enabledContrast.nonText)) {
          assert.ok(ratio >= 3.0, 'Enabled non-text contrast ' + label + ' expected >= 3.0, got ' + ratio);
        }

        // Separately measure enabled placement editor controls and draft pin contrast.
        await button('Move pin: Bench outlet · Ground floor · Closet (room 1)', page).click();
        const editorContrast = await page.evaluate(() => {
          const parseRgba = value => {
            const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/.exec(value);
            return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
          };
          const lum = rgb => rgb.slice(0, 3).map(v => {
            const c = v / 255;
            return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
          const contrast = (a, b) => {
            const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
            return Number(((l1 + 0.05) / (l2 + 0.05)).toFixed(2));
          };
          const editor = document.querySelector('#placement-editor');
          const input = document.querySelector('#pin-x');
          const cancel = document.querySelector('#cancel-location');
          const draft = document.querySelector('#map-draft-pin');
          const white = [255, 255, 255, 1];
          const editorBg = parseRgba(getComputedStyle(editor).backgroundColor);
          const cancelShadow = parseRgba(getComputedStyle(cancel).boxShadow.match(/rgba?\([^)]+\)/)[0]);
          return {
            controlsEnabledOpaque: !input.disabled && !cancel.disabled &&
              parseFloat(getComputedStyle(input).opacity) === 1 &&
              parseFloat(getComputedStyle(cancel).opacity) === 1 &&
              parseFloat(getComputedStyle(draft).opacity) === 1,
            editorBorderVsEditor: contrast(parseRgba(getComputedStyle(editor).borderTopColor), editorBg),
            inputBorderVsWhite: contrast(parseRgba(getComputedStyle(input).borderTopColor), white),
            cancelButtonBorderVsEditor: contrast(cancelShadow, editorBg),
            draftBorderVsFill: contrast(parseRgba(getComputedStyle(draft).borderTopColor), parseRgba(getComputedStyle(draft).backgroundColor)),
          };
        });
        assert.equal(editorContrast.controlsEnabledOpaque, true);
        for (const [label, ratio] of Object.entries(editorContrast)) {
          if (label === 'controlsEnabledOpaque') continue;
          assert.ok(ratio >= 3.0, 'Editor non-text contrast ' + label + ' expected >= 3.0, got ' + ratio);
        }

        // Cancel placement edit, check image-floor zoom controls and fictional edge pin reachability
        // via tap, keyboard, and accessible list, then verify stored records are untouched.
        await button('Cancel pin edit', page).click();
        await combobox('View floor plan', page).selectOption({ label: 'Basement' });
        const edgePin = button('Corner sensor · Basement · No room pin · Other · Unassigned', page);
        await edgePin.waitFor();
        const edgeMetrics = await edgePin.evaluate(btn => {
          const vp = document.querySelector('#map-viewport');
          const vr = vp.getBoundingClientRect();
          const br = btn.getBoundingClientRect();
          const clippedWidth = Math.max(0, Math.min(br.right, vr.right - vp.clientLeft) - Math.max(br.left, vr.left + vp.clientLeft));
          const clippedHeight = Math.max(0, Math.min(br.bottom, vr.bottom - vp.clientTop) - Math.max(br.top, vr.top + vp.clientTop));
          return {
            nominalWidth: br.width, nominalHeight: br.height,
            clippedWidth, clippedHeight,
            zoomButtonShadow: getComputedStyle(document.querySelector('#zoom-in')).boxShadow,
          };
        });
        assert.ok(edgeMetrics.nominalWidth >= 44 && edgeMetrics.nominalHeight >= 44);
        assert.ok(edgeMetrics.clippedWidth >= 44 && edgeMetrics.clippedHeight >= 44,
          'Edge pin at x=0 fits inside viewport padding unclipped at 100%');
        // Edge pin is reachable via actual tap, keyboard Tab+Enter, and device list Inspect button.
        await edgePin.tap();
        assert.equal(await edgePin.getAttribute('aria-pressed'), 'true');
        await button('Clear map selection', page).click();
        await tabTo(edgePin);
        assert.equal(await edgePin.evaluate(el => el.matches(':focus-visible')), true);
        await page.keyboard.press('Enter');
        assert.equal(await edgePin.getAttribute('aria-pressed'), 'true');
        await button('Clear map selection', page).click();
        await button('Inspect Corner sensor · Basement · No room', page).click();
        assert.equal(await edgePin.getAttribute('aria-pressed'), 'true');

        // Press, drag, and release on an image plan must also restore hover names afterward.
        await page.getByRole('checkbox', { name: 'Show device names on the map' }).uncheck();
        await button('Clear map selection', page).click();
        await page.locator('#map-viewport').scrollIntoViewIfNeeded();
        const planBox = await page.locator('#saved-plan').boundingBox();
        await page.mouse.move(planBox.x + 18, planBox.y + 18);
        await page.mouse.down();
        await page.mouse.move(planBox.x + 38, planBox.y + 28, { steps: 3 });
        assert.equal(await page.locator('#map-pins .pin-hovered').count(), 0);
        await page.mouse.up();
        const sumpPin = button('Sump plug · Basement · No room pin · Hardwired equipment · Verified', page);
        const sumpBox = await sumpPin.locator('.pin-marker').boundingBox();
        await page.mouse.move(sumpBox.x + sumpBox.width / 2, sumpBox.y + sumpBox.height / 2);
        assert.equal(await sumpPin.evaluate(el => el.classList.contains('pin-hovered')), true);
        assert.equal(await sumpPin.locator('.pin-name').isVisible(), true);
        await page.mouse.move(1, 1);

        const mZoom = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/.exec(edgeMetrics.zoomButtonShadow);
        const lum = rgb => rgb.map(v => {
          const c = v / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const zoomContrast = Number(((lum([255, 255, 255]) + 0.05) / (lum([Number(mZoom[1]), Number(mZoom[2]), Number(mZoom[3])]) + 0.05)).toFixed(2));
        assert.ok(zoomContrast >= 3.0, 'Zoom button border contrast expected >= 3.0, got ' + zoomContrast);

        const stored = await page.evaluate(() => new Promise((resolve, reject) => {
          const open = indexedDB.open('breaker-guru');
          open.onsuccess = () => {
            const db = open.result;
            const req = db.transaction('workspaces').objectStore('workspaces').get('sample');
            req.onsuccess = () => { db.close(); resolve(req.result); };
            req.onerror = () => reject(req.error);
          };
          open.onerror = () => reject(open.error);
        }));
        assert.equal(stored.revision, 'pin-contrast-r1');
        assert.deepEqual(stored.points.find(p => p.id === 'p-verified').placement, { x: 0.42, y: 0.3 });
        assert.equal(stored.points.find(p => p.id === 'p-unassigned').assignment, null);
      } finally {
        await context.close();
      }
    }),

    // Home overview: floors stack by level and one current floor drives the details and the map.
    runPhase('home overview stacks floors by level', async () => {
      const context = await observedContext();
      try {
        const page = await context.newPage();
        await seedSnapshot(page, {
          schemaVersion: 2, revision: 'house-r', breakers: [], points: [],
          floors: [
            { id: 'attic', name: 'Attic', level: 2 }, { id: 'cellar', name: 'Cellar', level: -1 },
            { id: 'ground', name: 'Ground floor' },
          ],
          rooms: [{ id: 'r-cellar', floorId: 'cellar', name: 'Wine room' }, { id: 'r-hall', floorId: 'ground', name: 'Hall' }],
          panelSettings: { roomId: 'r-cellar', slotCount: null },
        });
        const house = page.getByRole('list', { name: 'Floors, top to bottom' });
        const floors = () => house.locator('button strong').allTextContents();
        const current = async () => [
          await house.locator('button[aria-pressed="true"] strong').allTextContents(),
          await page.locator('#location-list h3').allTextContents(),
          await combobox('View floor plan', page).evaluate(select => select.selectedOptions[0].text),
        ];
        const shows = async name => assert.deepEqual(await current(), [[name], [name], name]);
        await page.locator('#record-r-hall').waitFor();
        assert.deepEqual(await floors(), ['Attic', 'Ground floor', 'Cellar']);
        await shows('Ground floor');

        // The drawing itself is clickable, and focus stays on the chosen floor.
        const slab = await house.locator('[data-floor="cellar"] .slab-top').boundingBox();
        await page.mouse.click(slab.x + 8, slab.y + slab.height * .43);
        await shows('Cellar');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.floor), 'cellar');
        const fill = id => house.locator('[data-floor="' + id + '"] .slab-top').evaluate(top => getComputedStyle(top).fill);
        assert.equal(await fill('attic'), await fill('ground'));
        assert.notEqual(await fill('cellar'), await fill('ground'));

        await combobox('View floor plan', page).selectOption({ label: 'Attic' });
        await shows('Attic');
        await button('View assigned room', page).click();
        await shows('Cellar');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'record-r-cellar');

        // Up and Down step through the stack and hand focus over at either end.
        const up = button('Up one floor', page);
        const down = button('Down one floor', page);
        const activeId = () => page.evaluate(() => document.activeElement.id);
        assert.equal(await down.isDisabled(), true);
        await up.click();
        await shows('Ground floor');
        assert.equal(await activeId(), 'floor-up');
        await page.keyboard.press('Enter');
        await shows('Attic');
        assert.equal(await up.isDisabled(), true);
        assert.equal(await activeId(), 'floor-down');
        await down.click();
        await down.click();
        await shows('Cellar');

        // New rooms start on the current floor, and a new floor starts above the rest.
        await button('Add room', page).click();
        assert.equal(await page.locator('#floor').inputValue(), 'cellar');
        await button('Cancel', page).click();
        await button('Add floor', page).click();
        const level = page.getByLabel('Level', { exact: true });
        assert.equal(await level.inputValue(), '3');
        await page.getByLabel('Name', { exact: true }).fill('Garage');
        await level.fill('1');
        await submit(page);
        await shows('Garage');
        assert.deepEqual(await floors(), ['Attic', 'Garage', 'Ground floor', 'Cellar']);
        await button('Edit floor: Garage', page).click();
        assert.equal(await level.inputValue(), '1');
        await level.fill('-2');
        await submit(page);
        await page.reload();
        await page.locator('#record-r-hall').waitFor();
        assert.deepEqual(await floors(), ['Attic', 'Ground floor', 'Cellar', 'Garage']);
      } finally {
        await context.close();
      }
    }),

    // The overview shares the map's floor, so it must not interrupt unfinished map work.
    runPhase('overview floor changes wait for map work', async () => {
      const context = await observedContext();
      try {
        const page = await context.newPage();
        const sketch = { width: 1000, height: 750, rooms: [] };
        const upper = Array.from({ length: 11 }, (_, i) => ({ id: 'f' + (i + 1), name: 'Floor ' + (i + 1), level: i + 1 }));
        await seedSnapshot(page, {
          schemaVersion: 2, revision: 'busy-r', breakers: [],
          floors: [{ id: 'f0', name: 'Floor 0', sketch }, ...upper],
          rooms: [{ id: 'r-panel', floorId: 'f1', name: 'Utility' }],
          panelSettings: { roomId: 'r-panel', slotCount: null },
          points: [{ id: 'p', floorId: 'f0', roomId: null, name: 'Lamp', kind: 'Light', assignment: null }],
        });
        await page.locator('.house-floor').first().waitFor();
        const current = () => combobox('View floor plan', page).inputValue();
        const editorHidden = () => page.locator('#placement-editor').isHidden();

        // An unsaved pin edit survives every overview route to another floor.
        await button('Place pin: Lamp · Floor 0 · No room', page).click();
        await page.locator('#pin-x').fill('30');
        await page.locator('#pin-y').fill('40');
        for (const control of ['#floor-up', '[data-floor="f2"] strong', '#view-panel-room']) {
          await page.locator(control).click();
          assert.equal(await current(), 'f0', control);
          assert.equal(await editorHidden(), false, control);
          assert.equal(await page.locator('#pin-x').inputValue(), '30');
          assert.equal(await page.evaluate(() => document.activeElement.id), 'cancel-location');
          await page.locator('#map-status').getByText('Finish or cancel the pin edit before changing floors.').waitFor();
        }

        // Both clicks land in one task, so the second always arrives during the save.
        await page.evaluate(() => {
          document.querySelector('#save-location').click();
          document.querySelector('#floor-up').click();
        });
        assert.match(await page.locator('#status').textContent(), /Wait for the pin to finish saving/);
        await page.locator('#map-status').getByText('Pin location saved in this browser.').waitFor();
        assert.equal(await current(), 'f0');
        await page.locator('#floor-up').click();
        assert.equal(await current(), 'f1');

        // An image import keeps its floor while the image is processed.
        await page.evaluate(bytes => {
          const files = new DataTransfer();
          files.items.add(new File([new Uint8Array(bytes)], 'fictional.png', { type: 'image/png' }));
          const input = document.querySelector('#plan-file');
          input.files = files.files;
          input.dispatchEvent(new Event('change'));
          document.querySelector('#floor-up').click();
        }, [...png]);
        const preview = page.getByRole('dialog', { name: 'Add floor plan: Floor 1' });
        await preview.waitFor();
        await preview.getByRole('button', { name: 'Cancel' }).click();
        assert.equal(await current(), 'f1');
        await page.locator('#floor-up').click();
        assert.equal(await current(), 'f2');

        // Every exposed part of a slab selects its own floor, not the one above.
        const wrong = await page.evaluate(() => {
          scrollTo({ top: document.querySelector('[data-floor="f0"]').getBoundingClientRect().top + scrollY - innerHeight / 2, behavior: 'instant' });
          const top = document.querySelector('[data-floor="f0"] .slab-top');
          const box = top.getBoundingClientRect();
          const inverse = top.getScreenCTM().inverse();
          let own = 0;
          let blank = 0;
          for (let x = box.left + 2; x < box.right; x += 3) for (let y = box.top + 2; y < box.bottom; y += 3) {
            if (!top.isPointInFill(new DOMPoint(x, y).matrixTransform(inverse))) continue;
            const hit = document.elementFromPoint(x, y);
            if (hit === top) own++;
            else if (hit.tagName !== 'polygon') blank++;
          }
          return { sampled: own > 100, blank };
        });
        assert.deepEqual(wrong, { sampled: true, blank: 0 });

        // A tall stack scrolls beneath the sticky navigation.
        assert.equal(await page.evaluate(() => {
          const label = document.querySelector('.house-label');
          scrollTo({ top: label.getBoundingClientRect().top + scrollY - 15, behavior: 'instant' });
          const { left, top } = label.getBoundingClientRect();
          return Boolean(document.elementFromPoint(left + 5, top + 8).closest('.sticky-top'));
        }), true);
      } finally {
        await context.close();
      }
    }),

    // 7. Mobile-width room lookup: recorded summaries, device filter, circuit
    // select, floor map, and main-panel room focus.
    runPhase('room circuit lookup, map, and panel-room focus', async () => {
      const context = await observedContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
      try {
        const page = await context.newPage();
        await seedSnapshot(page, {
          schemaVersion: 2,
          revision: 'room-lookup-r',
          floors: [
            { id: 'ground', name: 'Ground floor' },
            { id: 'upper', name: 'Upstairs' },
          ],
          rooms: [
            { id: 'r-kitchen', floorId: 'ground', name: 'Kitchen' },
            { id: 'r-closet-b', floorId: 'ground', name: 'Closet' },
            { id: 'r-closet-a', floorId: 'ground', name: 'Closet' },
            { id: 'r-loft', floorId: 'upper', name: 'Loft' },
          ],
          breakers: [
            { id: 'b-lights', panelId: 'main', positions: ['2'], name: 'Lights', panelLabel: null, amps: 15, poles: 1 },
            { id: 'b-outlets', panelId: 'main', positions: ['4'], name: 'Outlets', panelLabel: null, amps: 20, poles: 1 },
          ],
          panelSettings: { roomId: 'r-kitchen', slotCount: null },
          points: [
            { id: 'p-island', floorId: 'ground', roomId: 'r-kitchen', name: 'Island light', kind: 'Light',
              placement: { x: 0.3, y: 0.4 },
              assignment: { breakerId: 'b-lights', confidence: 'verified', evidence: 'Fictional check' } },
            { id: 'p-pantry', floorId: 'ground', roomId: 'r-kitchen', name: 'Pantry outlet', kind: 'Outlet',
              assignment: null },
            { id: 'p-closet-a', floorId: 'ground', roomId: 'r-closet-a', name: 'Closet light', kind: 'Light',
              assignment: { breakerId: 'b-lights', confidence: 'inferred', evidence: null } },
            { id: 'p-closet-b', floorId: 'ground', roomId: 'r-closet-b', name: 'Closet outlet', kind: 'Outlet',
              assignment: { breakerId: 'b-outlets', confidence: 'inferred', evidence: null } },
            { id: 'p-loft', floorId: 'upper', roomId: 'r-loft', name: 'Loft lamp', kind: 'Light',
              assignment: { breakerId: 'b-lights', confidence: 'inferred', evidence: null } },
            { id: 'p-hall', floorId: 'ground', roomId: null, name: 'Hall outlet', kind: 'Outlet',
              assignment: { breakerId: 'b-outlets', confidence: 'inferred', evidence: null } },
          ],
        }, 7, { ground: { bytes: [...png], type: 'image/png', width: 96, height: 60 } });
        await page.getByText('6 of 6 devices').waitFor();

        const kitchen = page.locator('#record-r-kitchen');
        await kitchen.getByText('Kitchen', { exact: true }).waitFor();
        await kitchen.getByText('Main panel', { exact: true }).waitFor();
        assert.equal(
          await kitchen.locator('.badge-panel-room').evaluate(badge => getComputedStyle(badge, '::before').content),
          'none',
        );
        await kitchen.getByText('2 devices · 1 circuit · 1 unassigned', { exact: true }).waitFor();
        await kitchen.getByRole('button', { name: 'View circuit: 2 · Lights for Kitchen on Ground floor', exact: true }).waitFor();
        assert.equal(await page.locator('#record-r-closet-a').getByText('Main panel', { exact: true }).count(), 0);
        await page.locator('#record-r-closet-a').getByText('1 device · 1 circuit · 0 unassigned', { exact: true }).waitFor();
        await page.locator('#record-r-closet-b').getByText('1 device · 1 circuit · 0 unassigned', { exact: true }).waitFor();
        // Only the current floor's rooms are listed; the overview switches floors.
        const house = page.getByRole('list', { name: 'Floors, top to bottom' });
        assert.equal(await page.locator('#record-r-loft').count(), 0);
        await house.getByRole('button', { name: /^Upstairs/ }).click();
        await page.locator('#record-r-loft').getByText('1 device · 1 circuit · 0 unassigned', { exact: true }).waitFor();

        await house.getByRole('button', { name: /^Ground floor/ }).click();
        await button('View devices: Kitchen on Ground floor', page).click();
        assert.equal(await page.evaluate(() => document.activeElement.id), 'filter-room');
        assert.equal(await combobox('Filter by floor', page).inputValue(), 'ground');
        assert.equal(await combobox('Filter by room', page).inputValue(), 'r-kitchen');
        await page.getByText('2 of 6 devices').waitFor();
        await page.getByRole('heading', { name: 'Island light', exact: true }).waitFor();
        await page.getByRole('heading', { name: 'Pantry outlet', exact: true }).waitFor();
        assert.equal(await page.getByRole('heading', { name: 'Hall outlet', exact: true }).count(), 0);

        await kitchen.getByRole('button', { name: 'View circuit: 2 · Lights for Kitchen on Ground floor', exact: true }).click();
        assert.equal(await page.evaluate(() => document.activeElement.id), 'record-b-lights');
        await page.locator('#record-b-lights').getByText('Selected circuit', { exact: true }).waitFor();

        await button('View map: Kitchen on Ground floor', page).click();
        assert.equal(await page.evaluate(() => document.activeElement.id), 'map-viewport');
        assert.equal(await combobox('View floor plan', page).inputValue(), 'ground');
        await page.getByRole('img', { name: 'Floor plan for Ground floor' }).waitFor();
        await page.getByText('Selected circuit: 2 · Lights · 3 linked devices').waitFor();

        await button('View assigned room', page).click();
        assert.equal(await page.evaluate(() => document.activeElement.id), 'record-r-kitchen');
        await kitchen.getByText('Main panel', { exact: true }).waitFor();

        await house.getByRole('button', { name: /^Upstairs/ }).click();
        await button('View map: Loft on Upstairs', page).click();
        assert.equal(await page.evaluate(() => document.activeElement.id), 'plan-floor');
        assert.equal(await combobox('View floor plan', page).inputValue(), 'upper');

        // View devices must follow the same last-used floor/room cue as a manual floor filter.
        const floorField = combobox('Floor', page);
        const roomField = combobox('Room (optional)', page);
        const chosen = field => field.evaluate(select => select.selectedOptions[0].text);
        await button('Clear filters', page).click();
        await button('Add device', page).click();
        await page.getByLabel('Name', { exact: true }).fill('Sink outlet');
        await floorField.selectOption({ label: 'Ground floor' });
        await roomField.selectOption({ label: 'Kitchen · Ground floor' });
        await submit(page);
        await house.getByRole('button', { name: /^Ground floor/ }).click();
        await button('View devices: Closet (room 1) on Ground floor', page).click();
        await button('Add device', page).click();
        assert.deepEqual([await chosen(floorField), await chosen(roomField)], ['Ground floor', 'Kitchen · Ground floor']);
        await button('Cancel', page).click();
        await house.getByRole('button', { name: /^Upstairs/ }).click();
        await button('View devices: Loft on Upstairs', page).click();
        await button('Add device', page).click();
        assert.deepEqual([await chosen(floorField), await chosen(roomField)], ['Upstairs', 'No room']);
        await button('Cancel', page).click();

        const stored = await page.evaluate(() => new Promise((resolve, reject) => {
          const open = indexedDB.open('breaker-guru');
          open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction('workspaces');
            const req = tx.objectStore('workspaces').get('sample');
            tx.oncomplete = () => { db.close(); resolve(req.result); };
            tx.onabort = () => reject(tx.error);
          };
          open.onerror = () => reject(open.error);
        }));
        assert.deepEqual(stored.rooms.map(room => [room.id, room.name, room.floorId]), [
          ['r-kitchen', 'Kitchen', 'ground'],
          ['r-closet-b', 'Closet', 'ground'],
          ['r-closet-a', 'Closet', 'ground'],
          ['r-loft', 'Loft', 'upper'],
        ]);
        assert.equal(stored.points.find(point => point.id === 'p-island').assignment.breakerId, 'b-lights');
        assert.equal(stored.points.find(point => point.id === 'p-pantry').assignment, null);
        assert.deepEqual(stored.panelSettings, { roomId: 'r-kitchen', slotCount: null });
      } finally {
        await context.close();
      }
    }),

    // 8. Narrow-screen pin placement: no unexpected numeric autofocus, keyboard flow,
    // 44px targets, zero overflow, zoom-while-placing, and zoomed edge-pin check.
    runPhase('narrow-screen pin placement without numeric autofocus', async () => {
      const context = await observedContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
      try {
        const page = await context.newPage();
        await seedSnapshot(page, {
          schemaVersion: 2,
          revision: 'narrow-place-r1',
          floors: [
            { id: 'ground', name: 'Ground floor' },
            { id: 'upper', name: 'Upstairs', sketch: { width: 1000, height: 750, rooms: [
              { roomId: 'r-loft', x: 60, y: 60, width: 420, height: 320 },
            ] } },
          ],
          rooms: [
            { id: 'r-kitchen', floorId: 'ground', name: 'Kitchen' },
            { id: 'r-loft', floorId: 'upper', name: 'Loft' },
          ],
          breakers: [
            { id: 'b-1', panelId: 'main', positions: ['1'], name: 'Kitchen outlets', panelLabel: null, amps: 20, poles: 1 },
          ],
          panelSettings: { roomId: 'r-kitchen', slotCount: 20, placement: { x: 1, y: 0.5 } },
          points: [
            { id: 'p-left', floorId: 'ground', roomId: 'r-kitchen', name: 'Left edge outlet', kind: 'Outlet',
              placement: { x: 0, y: 0.5 }, assignment: { breakerId: 'b-1', confidence: 'verified', evidence: 'Fictional' } },
            { id: 'p-right', floorId: 'ground', roomId: 'r-kitchen', name: 'Right edge light', kind: 'Light',
              placement: { x: 1, y: 0.98 }, assignment: { breakerId: 'b-1', confidence: 'inferred', evidence: null } },
            { id: 'p-unplaced', floorId: 'ground', roomId: 'r-kitchen', name: 'Island outlet', kind: 'Outlet',
              assignment: null },
            { id: 'p-loft', floorId: 'upper', roomId: 'r-loft', name: 'Loft outlet', kind: 'Outlet',
              assignment: null },
          ],
        }, 7, { ground: { bytes: [...png], type: 'image/png', width: 96, height: 60 } });
        await page.getByText('4 of 4 devices').waitFor();

        const inspectPlacementLayout = () => page.evaluate(() => {
          const de = document.documentElement;
          const active = document.activeElement;
          const sticky = document.querySelector('.sticky-top').getBoundingClientRect();
          const editorEl = document.querySelector('#placement-editor');
          const editor = editorEl.getBoundingClientRect();
          const zoom = document.querySelector('#map-zoom-controls');
          const zoomHidden = zoom.hidden;
          const zoomRect = zoomHidden ? null : zoom.getBoundingClientRect();
          const map = document.querySelector('#map-viewport').getBoundingClientRect();
          const pinX = document.querySelector('#pin-x');
          const pinY = document.querySelector('#pin-y');
          const xRect = pinX.getBoundingClientRect();
          const yRect = pinY.getBoundingClientRect();
          const actionable = [
            ...document.querySelectorAll('#placement-editor button, #placement-editor input, #map-zoom-controls button'),
          ].filter(el => el.offsetParent !== null).map(el => {
            const r = el.getBoundingClientRect();
            return { id: el.id, w: r.width, h: r.height, right: r.right };
          });
          const labelPick = document.querySelector('label.pick').getBoundingClientRect();
          const visibleMapHeight = Math.max(0, Math.min(map.bottom, innerHeight) - Math.max(map.top, sticky.bottom));
          return {
            clientWidth: de.clientWidth,
            documentOverflow: de.scrollWidth - de.clientWidth,
            placementOverflow: Math.max(
              editorEl.scrollWidth - editorEl.clientWidth,
              zoomHidden ? 0 : zoom.scrollWidth - zoom.clientWidth,
            ),
            maxControlRight: Math.max(...actionable.map(item => item.right)),
            activeId: active?.id ?? '',
            activeTag: active?.tagName ?? '',
            inputModes: [pinX.getAttribute('inputmode'), pinY.getAttribute('inputmode')],
            editorBelowSticky: editor.top >= sticky.bottom - 0.5,
            zoomBelowEditor: zoomHidden || zoomRect.top >= editor.bottom - 0.5,
            mapBelowZoom: zoomHidden ? map.top >= editor.bottom - 0.5 : map.top >= zoomRect.bottom - 0.5,
            visibleMapHeight,
            coordsSameRow: Math.abs(xRect.top - yRect.top) < 2,
            minTargetW: Math.min(...actionable.map(item => item.w)),
            minTargetH: Math.min(...actionable.map(item => item.h), labelPick.height),
          };
        });

        // Touch entry into Place pin must NOT autofocus numeric #pin-x, and keeps editor + zoom + map visible.
        await button('Place pin: Island outlet · Ground floor · Kitchen', page).tap();
        const initialPlace = await inspectPlacementLayout();
        assert.equal(initialPlace.activeId, 'placement-title');
        assert.notEqual(initialPlace.activeTag, 'INPUT');
        assert.deepEqual(initialPlace.inputModes, ['decimal', 'decimal']);
        assert.equal(initialPlace.documentOverflow, 0);
        assert.ok(initialPlace.clientWidth <= 360);
        assert.equal(initialPlace.placementOverflow, 0);
        assert.ok(initialPlace.maxControlRight <= initialPlace.clientWidth + 0.5);
        assert.equal(initialPlace.editorBelowSticky, true);
        assert.equal(initialPlace.zoomBelowEditor, true);
        assert.equal(initialPlace.mapBelowZoom, true);
        assert.ok(initialPlace.visibleMapHeight >= 150, 'Expected visible map area, got ' + initialPlace.visibleMapHeight);
        assert.equal(initialPlace.coordsSameRow, true);
        assert.ok(initialPlace.minTargetW >= 44 && initialPlace.minTargetH >= 44);

        // Zoom controls stay directly above the map while placing; tapping the zoomed plan previews without focusing numeric inputs.
        await button('Zoom in', page).tap();
        await page.locator('#zoom-level').getByText('150%').waitFor();
        const planBox = await page.locator('#saved-plan').boundingBox();
        await page.touchscreen.tap(planBox.x + planBox.width * 0.4, planBox.y + planBox.height * 0.6);
        await page.locator('#map-status').getByText(/Location previewed/).waitFor();
        assert.equal(await page.locator('#map-draft-pin').isVisible(), true);
        assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), 'INPUT');

        // If a user manually focuses a numeric input and then taps the map, focus leaves the input.
        await page.locator('#pin-x').focus();
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'pin-x');
        await page.touchscreen.tap(planBox.x + planBox.width * 0.55, planBox.y + planBox.height * 0.45);
        assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), 'INPUT');

        await button('Save pin location', page).tap();
        const islandPin = button('Island outlet · Ground floor · Kitchen pin · Outlet · Unassigned', page);
        await islandPin.waitFor();
        assert.equal(await islandPin.evaluate(el => document.activeElement === el), true);
        await button('Reset view', page).tap();

        // #94 selected-pin quick action opens placement without numeric autofocus and restores summary focus on cancel.
        const summaryMove = page.locator('#map-pin-quick-actions')
          .getByRole('button', { name: 'Move pin for selected pin: Island outlet · Ground floor · Kitchen', exact: true });
        await summaryMove.tap();
        const summaryPlace = await inspectPlacementLayout();
        assert.equal(summaryPlace.activeId, 'placement-title');
        assert.equal(summaryPlace.documentOverflow, 0);
        await button('Cancel pin edit', page).tap();
        assert.equal(await summaryMove.evaluate(el => document.activeElement === el), true);

        // Panel placement entry also avoids numeric autofocus.
        await button('Move panel pin', page).tap();
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'placement-title');
        await button('Cancel pin edit', page).tap();

        // Keyboard flow: Enter on Move pin focuses #placement-title visibly, Tab reaches #pin-x, #pin-y, and Save.
        const moveIsland = button('Move pin: Island outlet · Ground floor · Kitchen', page);
        await moveIsland.focus();
        await page.keyboard.press('Enter');
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'placement-title');
        assert.equal(await page.locator('#placement-title').evaluate(el => el.matches(':focus-visible')), true);
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'pin-x');
        await page.keyboard.type('42');
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'pin-y');
        await page.keyboard.type('38');
        assert.deepEqual(
          await page.locator('#map-draft-pin').evaluate(el => [el.style.left, el.style.top]),
          ['42%', '38%'],
        );
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'save-location');
        await page.keyboard.press('Enter');
        await page.locator('#placement-editor').waitFor({ state: 'hidden' });
        assert.deepEqual(await islandPin.evaluate(el => [el.style.left, el.style.top]), ['42%', '38%']);

        // Narrower viewports (360x640 and 320x568) keep zero document overflow (clientWidth baseline), 44px targets, side-by-side coords, and visible map.
        for (const viewport of [{ width: 360, height: 640 }, { width: 320, height: 568 }]) {
          await page.setViewportSize(viewport);
          await moveIsland.tap();
          const metrics = await inspectPlacementLayout();
          assert.equal(metrics.activeId, 'placement-title');
          assert.equal(metrics.documentOverflow, 0,
            'Zero document horizontal overflow at ' + viewport.width + 'x' + viewport.height);
          assert.ok(metrics.clientWidth <= viewport.width);
          assert.equal(metrics.placementOverflow, 0);
          assert.ok(metrics.maxControlRight <= metrics.clientWidth + 0.5);
          assert.equal(metrics.editorBelowSticky, true);
          assert.equal(metrics.zoomBelowEditor, true);
          assert.equal(metrics.mapBelowZoom, true);
          assert.equal(metrics.coordsSameRow, true,
            'Expected side-by-side coordinate inputs at ' + viewport.width + 'x' + viewport.height);
          assert.ok(metrics.visibleMapHeight >= 60,
            'Expected visible map at ' + viewport.width + 'x' + viewport.height + ', got ' + metrics.visibleMapHeight);
          assert.ok(metrics.minTargetW >= 44 && metrics.minTargetH >= 44);
          // Clear-pin confirmation keeps zero document overflow and >= 44px targets.
          await button('Clear pin…', page).tap();
          const clearCheck = await page.evaluate(() => {
            const de = document.documentElement;
            const buttons = [...document.querySelectorAll('#placement-editor button')]
              .filter(el => el.offsetParent !== null)
              .map(el => el.getBoundingClientRect());
            return {
              clientWidth: de.clientWidth,
              documentOverflow: de.scrollWidth - de.clientWidth,
              minW: Math.min(...buttons.map(r => r.width)),
              minH: Math.min(...buttons.map(r => r.height)),
            };
          });
          assert.equal(clearCheck.documentOverflow, 0);
          assert.ok(clearCheck.clientWidth <= viewport.width);
          assert.ok(clearCheck.minW >= 44 && clearCheck.minH >= 44);
          await button('Cancel pin edit', page).tap();
        }

        // Zoomed (300%) scrolled image plan keeps edge pins unclipped when scrolled into view and tap-selectable.
        await page.setViewportSize({ width: 360, height: 740 });
        for (let step = 0; step < 3; step++) await button('Zoom in', page).tap();
        await page.locator('#zoom-level').getByText('300%').waitFor();
        const edgeZoom = await page.evaluate(() => {
          const vp = document.querySelector('#map-viewport');
          const measure = (selector, scrollX, scrollY) => {
            vp.scrollTo(scrollX, scrollY);
            const vr = vp.getBoundingClientRect();
            const br = document.querySelector(selector).getBoundingClientRect();
            return {
              visW: Math.max(0, Math.min(br.right, vr.right - vp.clientLeft) - Math.max(br.left, vr.left + vp.clientLeft)),
              visH: Math.max(0, Math.min(br.bottom, vr.bottom - vp.clientTop) - Math.max(br.top, vr.top + vp.clientTop)),
            };
          };
          return {
            left: measure('[data-point="p-left"]', 0, 0),
            right: measure('[data-point="p-right"]', 99999, 99999),
            panel: measure('.panel-pin', 99999, 0),
          };
        });
        assert.ok(edgeZoom.left.visW >= 44 && edgeZoom.left.visH >= 44);
        assert.ok(edgeZoom.right.visW >= 44 && edgeZoom.right.visH >= 44);
        assert.ok(edgeZoom.panel.visW >= 56 && edgeZoom.panel.visH >= 44);
        await page.locator('#map-viewport').evaluate(el => el.scrollTo(0, 0));
        await button('Left edge outlet · Ground floor · Kitchen pin · Outlet · Verified', page).tap();
        assert.equal(
          await button('Left edge outlet · Ground floor · Kitchen pin · Outlet · Verified', page).getAttribute('aria-pressed'),
          'true',
        );
        await button('Reset view', page).tap();

        // Scoped placement-region check at 200% default browser font size (32px root) against documentElement.clientWidth
        // on the image floor (editor + zoom controls). Pre-existing page-level 200% overflow in header/breaker rows is
        // outside #77 scope, so we check the placement region's own bounds and scrollWidth explicitly.
        const inspectScopedPlacementAt200 = () => page.evaluate(() => {
          const de = document.documentElement;
          de.style.fontSize = '32px';
          try {
            const clientWidth = de.clientWidth;
            const editorEl = document.querySelector('#placement-editor');
            const zoomEl = document.querySelector('#map-zoom-controls');
            const zoomHidden = zoomEl.hidden;
            const regions = zoomHidden ? [editorEl] : [editorEl, zoomEl];
            const controls = regions.flatMap(region =>
              [...region.querySelectorAll('button, input, legend, p, span')]
                .filter(el => el.offsetParent !== null)
                .map(el => el.getBoundingClientRect().right));
            return {
              clientWidth,
              editorOverflow: editorEl.scrollWidth - editorEl.clientWidth,
              zoomOverflow: zoomHidden ? 0 : zoomEl.scrollWidth - zoomEl.clientWidth,
              maxRegionRight: Math.max(...regions.map(el => el.getBoundingClientRect().right)),
              maxControlRight: Math.max(...controls),
            };
          } finally {
            de.style.fontSize = '';
          }
        });
        await moveIsland.tap();
        const imageAt200 = await inspectScopedPlacementAt200();
        assert.ok(imageAt200.clientWidth <= 360);
        assert.equal(imageAt200.editorOverflow, 0);
        assert.equal(imageAt200.zoomOverflow, 0);
        assert.ok(imageAt200.maxRegionRight <= imageAt200.clientWidth + 0.5);
        assert.ok(imageAt200.maxControlRight <= imageAt200.clientWidth + 0.5);
        await button('Cancel pin edit', page).tap();

        // Room sketch floor at 320x568: zoom controls stay hidden, tap-to-place works with zero document overflow.
        await page.setViewportSize({ width: 320, height: 568 });
        await combobox('View floor plan', page).selectOption({ label: 'Upstairs' });
        assert.equal(await page.locator('#map-zoom-controls').isHidden(), true);
        await button('Place pin: Loft outlet · Upstairs · Loft', page).tap();
        const sketchMetrics = await inspectPlacementLayout();
        assert.equal(sketchMetrics.activeId, 'placement-title');
        assert.equal(sketchMetrics.documentOverflow, 0);
        assert.ok(sketchMetrics.clientWidth <= 320);
        assert.equal(sketchMetrics.placementOverflow, 0);
        assert.ok(sketchMetrics.visibleMapHeight >= 100);
        const sketchBox = await page.locator('#saved-sketch').boundingBox();
        await page.touchscreen.tap(sketchBox.x + sketchBox.width * 0.3, sketchBox.y + sketchBox.height * 0.35);
        await button('Save pin location', page).tap();
        await button('Loft outlet · Upstairs · Loft pin · Outlet · Unassigned', page).waitFor();

        // Scoped placement-region check at 200% default browser font size on the sketch floor.
        await page.setViewportSize({ width: 360, height: 740 });
        await button('Move pin: Loft outlet · Upstairs · Loft', page).tap();
        const sketchAt200 = await inspectScopedPlacementAt200();
        assert.ok(sketchAt200.clientWidth <= 360);
        assert.equal(sketchAt200.editorOverflow, 0);
        assert.ok(sketchAt200.maxRegionRight <= sketchAt200.clientWidth + 0.5);
        assert.ok(sketchAt200.maxControlRight <= sketchAt200.clientWidth + 0.5);
        await button('Cancel pin edit', page).tap();
      } finally {
        await context.close();
      }
    }),
    // Adding a room without leaving the device editor.
    runPhase('new room from the device editor', async () => {
      const context = await observedContext({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
      try {
        const page = await context.newPage();
        await seedSnapshot(page, {
          schemaVersion: 2, revision: 'new-room',
          floors: [{ id: 'ground', name: 'Ground floor' }, { id: 'up', name: 'Upstairs' }],
          rooms: [], breakers: [], points: [],
        });
        const stored = () => page.evaluate(() => new Promise((resolve, reject) => {
          const open = indexedDB.open('breaker-guru');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const read = open.result.transaction('workspaces').objectStore('workspaces').get('sample');
            read.onsuccess = () => { open.result.close(); resolve(read.result); };
            read.onerror = () => reject(read.error);
          };
        }));
        const editor = page.locator('#editor');
        const name = editor.getByLabel('Name', { exact: true });
        const newRoom = editor.getByLabel('New room name', { exact: true });
        const room = combobox('Room (optional)', page);
        const roomText = () => room.evaluate(select => select.selectedOptions[0].text);

        // Canceling records neither the room nor the device.
        await button('Add device', page).click();
        assert.equal(await newRoom.isVisible(), false);
        await name.fill('Fictional lamp');
        await room.selectOption({ label: 'New room…' });
        await newRoom.fill('Abandoned');
        await button('Cancel', page).click();
        assert.deepEqual((await stored()).rooms, []);

        // Other record types still save after an abandoned new room.
        await button('Add breaker', page).click();
        await name.fill('Fictional circuit');
        await page.getByLabel('Panel positions (one per line)').fill('2');
        await submit(page);

        // The draft room follows a floor change, and a missing name saves nothing.
        await button('Add device', page).click();
        await name.fill('Fictional lamp');
        await room.selectOption({ label: 'New room…' });
        assert.equal(await newRoom.inputValue(), '');
        await button('Save', page).click();
        assert.equal(await editor.isVisible(), true);
        await newRoom.fill('   ');
        await button('Save', page).click();
        await editor.getByText('Enter a name for the new room.', { exact: true }).waitFor();
        assert.deepEqual((await stored()).points, []);
        await newRoom.fill('Studio');
        await combobox('Floor', page).selectOption({ label: 'Upstairs' });
        assert.equal(await newRoom.inputValue(), 'Studio');
        assert.ok((await newRoom.boundingBox()).height >= 44);
        assert.ok(await editor.evaluate(el => el.scrollWidth <= el.clientWidth));

        // The next device starts in the room just added, rather than adding it again.
        await button('Save & add another', page).click();
        await editor.getByText('Saved Fictional lamp · Upstairs · Studio. Add the next device.').waitFor();
        assert.equal(await roomText(), 'Studio · Upstairs');
        assert.equal(await newRoom.isVisible(), false);
        await name.fill('Fictional outlet');
        await submit(page);
        let data = await stored();
        assert.deepEqual(data.rooms.map(item => [item.name, item.floorId]), [['Studio', 'up']]);
        assert.deepEqual(data.points.map(item => item.roomId), [data.rooms[0].id, data.rooms[0].id]);

        // An existing device can move into a new room.
        await button('Edit device: Fictional outlet · Upstairs · Studio', page).click();
        await room.selectOption({ label: 'New room…' });
        await newRoom.fill('Den');
        await submit(page);
        await button('Edit device: Fictional outlet · Upstairs · Den', page).waitFor();
        data = await stored();
        assert.deepEqual(data.rooms.map(item => item.name), ['Studio', 'Den']);
        assert.equal(data.points.length, 2);

        // A save refused because another tab saved first adds no room.
        await button('Add device', page).click();
        await name.fill('Late lamp');
        await room.selectOption({ label: 'New room…' });
        await newRoom.fill('Late room');
        const other = await context.newPage();
        await other.goto(url);
        await button('Add floor', other).click();
        await other.locator('#name').fill('Attic');
        await submit(other);
        await button('Save', page).click();
        await editor.getByText(/^Not saved. The directory changed in another tab/).waitFor();
        assert.equal(await newRoom.inputValue(), 'Late room');
        data = await stored();
        assert.deepEqual([data.rooms.length, data.points.length, data.floors.length], [2, 2, 3]);
      } finally {
        await context.close();
      }
    }),
  ]);

  const failures = outcomes.filter(outcome => outcome.status === 'rejected');
  if (failures.length) throw new AggregateError(failures.map(outcome => outcome.reason), 'Browser phase failures');
  assert.ok(staticRequests > 0, 'The observer must see actual app requests.');
  assert.deepEqual(unexpected, [], 'No non-static, external, query-bearing, body-bearing, or WebSocket requests.');
  console.log('Browser suite: Chrome ' + browser.version() + ' (' +
    ((performance.now() - started) / 1000).toFixed(1) + 's wall time, ' +
    staticRequests + ' local static GET requests, zero unexpected network requests).');
});
