import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { chromium } from 'playwright-core';

const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png' };

test('fictional circuit toggle, pin actions, layout focus, and sticky offsets', async t => {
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
  const context = await browser.newContext({
    viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true,
  });
  t.after(() => context.close());
  const page = await context.newPage();
  const unexpected = [];
  const staticPaths = new Set(['/', '/fixture', ...builtPaths]);
  context.on('request', request => {
    const target = new URL(request.url());
    if (target.origin === url && staticPaths.has(target.pathname) &&
        request.method() === 'GET' && !target.search && request.postData() === null) return;
    if (target.protocol === 'blob:' && target.origin === url) return;
    unexpected.push(request.url());
  });

  const button = (name, tab = page) => tab.getByRole('button', { name, exact: true });
  const png = Buffer.from(await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 60;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#144667';
    ctx.fillRect(0, 0, 96, 60);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    return [...new Uint8Array(await blob.arrayBuffer())];
  }));

  await page.goto(url + '/fixture');
  await page.evaluate(({ bytes }) => new Promise((resolve, reject) => {
    const data = {
      schemaVersion: 2,
      revision: 'select-r',
      floors: [{
        id: 'ground', name: 'Ground floor',
        plan: { blob: new Blob([Uint8Array.from(bytes)], { type: 'image/png' }), width: 96, height: 60 },
      }],
      rooms: [{ id: 'kitchen', floorId: 'ground', name: 'Kitchen' }],
      panelSettings: { roomId: 'kitchen', slotCount: 4 },
      breakers: [
        { id: 'study', panelId: 'main', positions: ['2'], physicalSlots: [2], name: 'Study',
          panelLabel: null, amps: 15, poles: 1 },
        { id: 'hall', panelId: 'main', positions: ['4'], physicalSlots: [4], name: 'Hall',
          panelLabel: null, amps: null, poles: null },
      ],
      points: [
        { id: 'west', floorId: 'ground', roomId: 'kitchen', name: 'West wall', kind: 'Outlet',
          placement: { x: 0.32, y: 0.41 },
          assignment: { breakerId: 'study', confidence: 'verified', evidence: 'Fictional note' } },
        { id: 'lamp', floorId: 'ground', roomId: 'kitchen', name: 'Island lamp', kind: 'Light',
          placement: { x: 0.68, y: 0.55 }, assignment: null },
      ],
    };
    const request = indexedDB.open('breaker-guru', 7);
    request.onupgradeneeded = () => request.result.createObjectStore('workspaces').put(data, 'sample');
    request.onsuccess = () => { request.result.close(); resolve(); };
    request.onerror = () => reject(request.error);
  }), { bytes: [...png] });
  await page.goto(url);
  await page.getByText('2 of 2 devices').waitFor();

  const kitchen = page.locator('#record-kitchen');
  await kitchen.getByText('2 devices · 1 circuit · 1 unassigned', { exact: true }).waitFor();

  const sticky = () => page.evaluate(() => {
    const top = document.querySelector('.sticky-top');
    const styles = getComputedStyle(document.documentElement);
    return {
      stickyHeight: top.offsetHeight,
      cssSticky: styles.getPropertyValue('--sticky-height').trim(),
      bulkHeight: styles.getPropertyValue('--bulk-height').trim(),
      covered: styles.getPropertyValue('--covered').trim(),
      overflowX: document.documentElement.scrollWidth <= innerWidth,
    };
  });
  const beforeSticky = await sticky();
  assert.equal(beforeSticky.cssSticky, beforeSticky.stickyHeight + 'px');
  assert.equal(beforeSticky.overflowX, true);

  const studySelect = button('Select circuit: 2 · Study');
  await studySelect.click();
  await page.locator('#record-study').getByText('Selected circuit', { exact: true }).waitFor();
  assert.equal(await studySelect.getAttribute('aria-pressed'), 'true');
  assert.equal(await studySelect.evaluate(el => document.activeElement === el), true);
  await studySelect.click();
  await page.getByText('No circuit selected.', { exact: true }).waitFor();
  assert.equal(await studySelect.getAttribute('aria-pressed'), 'false');
  assert.equal(await studySelect.evaluate(el => document.activeElement === el), true);
  assert.equal(await page.locator('#record-study').getByText('Selected circuit', { exact: true }).count(), 0);

  await button('Show panel layout').click();
  const layout = page.getByRole('region', { name: 'Panel layout', exact: true });
  const slot = layout.getByRole('button', { name: /^Slot 2 · Recorded position/ });
  await slot.focus();
  await page.keyboard.press('Enter');
  assert.equal(await slot.evaluate(el => document.activeElement === el), true);
  assert.equal(await slot.getAttribute('aria-pressed'), 'true');
  await page.locator('#record-study').getByText('Selected circuit', { exact: true }).waitFor();
  await page.keyboard.press('Enter');
  assert.equal(await slot.evaluate(el => document.activeElement === el), true);
  assert.equal(await slot.getAttribute('aria-pressed'), 'false');
  await page.getByText('No circuit selected.', { exact: true }).waitFor();

  await kitchen.getByRole('button', { name: 'View circuit: 2 · Study for Kitchen on Ground floor', exact: true }).click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'record-study');
  await page.locator('#record-study').getByText('Selected circuit', { exact: true }).waitFor();

  await page.getByRole('link', { name: 'Map', exact: true }).click();
  const westPin = button('West wall · Ground floor · Kitchen pin · Outlet · Verified');
  const lampPin = button('Island lamp · Ground floor · Kitchen pin · Light · Unassigned');
  await westPin.waitFor();
  await westPin.click();
  assert.equal(await studySelect.getAttribute('aria-pressed'), 'true');
  await studySelect.click();
  await page.getByText('No device selected.', { exact: true }).waitFor();
  assert.equal(await studySelect.getAttribute('aria-pressed'), 'false');
  await westPin.click();
  const pinPanel = page.getByRole('region', { name: 'Selected pin', exact: true });
  await pinPanel.getByText(
    'Selected pin: West wall · Kitchen · Outlet · Recorded association: 2 · Study · Verified · Placed',
    { exact: true },
  ).waitFor();
  assert.equal(await westPin.getAttribute('aria-pressed'), 'true');
  await pinPanel.getByRole('button', { name: 'Device details for selected pin: West wall · Ground floor · Kitchen', exact: true }).click();
  const detail = page.getByRole('region', { name: 'Device details: West wall' });
  await detail.waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'device-detail');
  await button('Close details').click();

  await westPin.click();
  const summaryMove = pinPanel.getByRole('button', { name: 'Move pin for selected pin: West wall · Ground floor · Kitchen', exact: true });
  await summaryMove.click();
  await page.getByRole('form', { name: 'Edit pin location: West wall · Ground floor · Kitchen' }).waitFor();
  await button('Cancel pin edit').click();
  await westPin.waitFor();
  assert.equal(await westPin.getAttribute('aria-pressed'), 'true');
  assert.equal(await summaryMove.evaluate(el => document.activeElement === el), true);
  assert.deepEqual(await westPin.evaluate(pin => [pin.style.left, pin.style.top]), ['32%', '41%']);
  await button('Clear map selection').click();
  await page.getByText('No device selected.', { exact: true }).waitFor();
  assert.equal(await pinPanel.isVisible(), false);

  await lampPin.click();
  await pinPanel.getByText(
    'Selected pin: Island lamp · Kitchen · Light · Recorded association: Unassigned · Unassigned · Placed',
    { exact: true },
  ).waitFor();
  await button('Clear map selection').click();
  await page.getByText('No circuit selected.', { exact: true }).waitFor();

  await page.getByRole('checkbox', { name: 'Select West wall · Ground floor · Kitchen for bulk assignment' }).check();
  await page.locator('#points').evaluate(list => {
    const sticky = document.querySelector('.sticky-top').getBoundingClientRect().bottom;
    window.scrollBy(0, list.getBoundingClientRect().top - sticky - 24);
  });
  const afterBulk = await sticky();
  assert.equal(afterBulk.cssSticky, afterBulk.stickyHeight + 'px');
  assert.notEqual(afterBulk.bulkHeight, '0px');
  const stickyLayout = await page.evaluate(() => ({
    bulkTop: document.querySelector('#bulk-actions').getBoundingClientRect().top,
    stickyBottom: document.querySelector('.sticky-top').getBoundingClientRect().bottom,
    bulkPosition: getComputedStyle(document.querySelector('#bulk-actions')).position,
  }));
  assert.equal(stickyLayout.bulkPosition, 'sticky');
  assert.ok(Math.abs(stickyLayout.bulkTop - stickyLayout.stickyBottom) < 2,
    'Bulk bar stays under the sticky nav: ' + JSON.stringify(stickyLayout));
  await page.getByRole('link', { name: 'Devices', exact: true }).focus();
  assert.ok(await page.evaluate(() => {
    const link = document.activeElement.getBoundingClientRect();
    return link.top >= 0 && link.bottom <= innerHeight;
  }), 'Focused sticky nav stays on screen.');
  assert.equal((await sticky()).overflowX, true);
  await westPin.click();
  await pinPanel.waitFor();
  assert.equal((await sticky()).cssSticky, afterBulk.cssSticky);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  assert.deepEqual(unexpected, []);
});

async function openWitness(t, snapshot, planFloor) {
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
  const context = await browser.newContext({
    viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true,
  });
  context.setDefaultTimeout(5_000);
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(url + '/fixture');
  const images = {};
  if (planFloor) images[planFloor] = { bytes: await fictionalPng(page), type: 'image/png', width: 96, height: 60 };
  await page.evaluate(({ data, images }) => new Promise((resolve, reject) => {
    for (const floor of data.floors ?? []) {
      const asset = images[floor.id];
      if (asset) {
        floor.plan = {
          blob: new Blob([Uint8Array.from(asset.bytes)], { type: asset.type }),
          width: asset.width, height: asset.height,
        };
      }
    }
    const request = indexedDB.open('breaker-guru', 7);
    request.onupgradeneeded = () => request.result.createObjectStore('workspaces').put(data, 'sample');
    request.onsuccess = () => { request.result.close(); resolve(); };
    request.onerror = () => reject(request.error);
  }), { data: snapshot, images });
  await page.goto(url);
  return page;
}

async function fictionalPng(page) {
  return await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 60;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#144667';
    ctx.fillRect(0, 0, 96, 60);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
}

test('multi-label layout restores the exact activated slot and fallback label', async t => {
  const page = await openWitness(t, {
    schemaVersion: 2,
    revision: 'layout-r',
    floors: [{ id: 'ground', name: 'Ground floor' }],
    rooms: [],
    panelSettings: { roomId: null, slotCount: 8 },
    breakers: [
      { id: 'range', panelId: 'main', positions: ['5', '7'], name: 'Range',
        panelLabel: null, amps: null, poles: null },
      { id: 'notes', panelId: 'main', positions: ['A-3', 'B-1'], name: 'Notes',
        panelLabel: null, amps: null, poles: null },
    ],
    points: [],
  });
  await page.getByText('0 of 0 devices').waitFor();
  await page.getByRole('button', { name: 'Show panel layout', exact: true }).click();
  const layout = page.getByRole('region', { name: 'Panel layout', exact: true });
  const slot5 = layout.getByRole('button', { name: /^Slot 5 · Suggested by label/ });
  const slot7 = layout.getByRole('button', { name: /^Slot 7 · Suggested by label/ });
  const fallbackA = layout.getByRole('button', { name: /^Entered position: A-3/ });
  const fallbackB = layout.getByRole('button', { name: /^Entered position: B-1/ });
  await slot7.focus();
  await page.keyboard.press('Enter');
  assert.equal(await slot7.evaluate(el => document.activeElement === el), true);
  assert.equal(await slot5.evaluate(el => document.activeElement === el), false);
  assert.equal(await slot7.getAttribute('aria-pressed'), 'true');
  assert.equal(await slot5.getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Space');
  assert.equal(await slot7.evaluate(el => document.activeElement === el), true);
  assert.equal(await slot7.getAttribute('aria-pressed'), 'false');
  await fallbackB.focus();
  await page.keyboard.press('Enter');
  assert.equal(await fallbackB.evaluate(el => document.activeElement === el), true);
  assert.equal(await fallbackA.evaluate(el => document.activeElement === el), false);
  await page.keyboard.press('Space');
  assert.equal(await fallbackB.evaluate(el => document.activeElement === el), true);
  assert.equal(await fallbackB.getAttribute('aria-pressed'), 'false');
});

test('pressed circuit button clears a selected linked device', async t => {
  const page = await openWitness(t, {
    schemaVersion: 2,
    revision: 'device-r',
    floors: [{ id: 'ground', name: 'Ground floor' }],
    rooms: [{ id: 'kitchen', floorId: 'ground', name: 'Kitchen' }],
    breakers: [{ id: 'study', panelId: 'main', positions: ['2'], physicalSlots: [2], name: 'Study',
      panelLabel: null, amps: 15, poles: 1 }],
    points: [{ id: 'west', floorId: 'ground', roomId: 'kitchen', name: 'West wall', kind: 'Outlet',
      assignment: { breakerId: 'study', confidence: 'verified', evidence: null } }],
  });
  await page.getByText('1 of 1 devices').waitFor();
  await page.getByRole('button', { name: 'View details: West wall · Ground floor · Kitchen', exact: true }).click();
  const studySelect = page.getByRole('button', { name: 'Select circuit: 2 · Study', exact: true });
  assert.equal(await studySelect.getAttribute('aria-pressed'), 'true');
  await studySelect.click();
  await page.getByText('No device selected.', { exact: true }).waitFor();
  assert.equal(await studySelect.getAttribute('aria-pressed'), 'false');
  assert.equal(await page.getByRole('region', { name: 'Device details: West wall' }).isVisible(), false);
  await page.getByRole('button', { name: 'Show panel layout', exact: true }).click();
  await page.getByRole('button', { name: 'View details: West wall · Ground floor · Kitchen', exact: true }).click();
  const slot = page.getByRole('region', { name: 'Panel layout', exact: true })
    .getByRole('button', { name: /^Slot 2 · Recorded position/ });
  assert.equal(await slot.getAttribute('aria-pressed'), 'true');
  await slot.click();
  await page.getByText('No device selected.', { exact: true }).waitFor();
  assert.equal(await slot.getAttribute('aria-pressed'), 'false');
});

test('summary pin cancel restores the summary control and list cancel stays on the list', async t => {
  const seeded = await openWitness(t, {
    schemaVersion: 2,
    revision: 'pin-r',
    floors: [{ id: 'ground', name: 'Ground floor' }],
    rooms: [{ id: 'kitchen', floorId: 'ground', name: 'Kitchen' }],
    breakers: [],
    points: [
      { id: 'west', floorId: 'ground', roomId: 'kitchen', name: 'West wall', kind: 'Outlet',
        placement: { x: 0.32, y: 0.41 }, assignment: null },
      { id: 'spare', floorId: 'ground', roomId: 'kitchen', name: 'Spare outlet', kind: 'Outlet',
        assignment: null },
    ],
  }, 'ground');
  await seeded.getByText('2 of 2 devices').waitFor();
  const westPin = seeded.getByRole('button', { name: 'West wall · Ground floor · Kitchen pin · Outlet · Unassigned', exact: true });
  await westPin.click();
  const pinPanel = seeded.getByRole('region', { name: 'Selected pin', exact: true });
  const summaryMove = pinPanel.getByRole('button', { name: 'Move pin for selected pin: West wall · Ground floor · Kitchen', exact: true });
  await summaryMove.click();
  await seeded.getByRole('form', { name: 'Edit pin location: West wall · Ground floor · Kitchen' }).waitFor();
  await seeded.getByRole('button', { name: 'Cancel pin edit', exact: true }).click();
  assert.equal(await summaryMove.evaluate(el => document.activeElement === el), true);
  assert.equal(await westPin.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await westPin.evaluate(pin => [pin.style.left, pin.style.top]), ['32%', '41%']);

  const listMove = seeded.getByRole('button', { name: 'Move pin: West wall · Ground floor · Kitchen', exact: true });
  await listMove.click();
  await seeded.getByRole('button', { name: 'Cancel pin edit', exact: true }).click();
  assert.equal(await listMove.evaluate(el => document.activeElement === el), true);

  const summaryPlace = pinPanel.getByRole('button', { name: 'Place pin for selected pin: Spare outlet · Ground floor · Kitchen', exact: true });
  await seeded.getByRole('button', { name: 'Inspect Spare outlet · Ground floor · Kitchen', exact: true }).click();
  await summaryPlace.click();
  await seeded.getByRole('form', { name: 'Edit pin location: Spare outlet · Ground floor · Kitchen' }).waitFor();
  await seeded.getByRole('button', { name: 'Cancel pin edit', exact: true }).click();
  assert.equal(await summaryPlace.evaluate(el => document.activeElement === el), true);

  await westPin.click();
  await summaryMove.click();
  await seeded.getByRole('spinbutton', { name: 'From left (%)' }).fill('40');
  await seeded.getByRole('spinbutton', { name: 'From top (%)' }).fill('50');
  await seeded.getByRole('button', { name: 'Save pin location', exact: true }).click();
  await seeded.waitForFunction(() => document.activeElement.classList.contains('map-pin'));
  assert.deepEqual(await westPin.evaluate(pin => [pin.style.left, pin.style.top]), ['40%', '50%']);
});

test('sorting devices leaves the map alone unless it removes a filtered-out spotlight', async t => {
  const device = (id, name, kind, x) => ({
    id, floorId: 'ground', roomId: null, name, kind, placement: { x, y: 0.5 }, assignment: null,
  });
  const page = await openWitness(t, {
    schemaVersion: 2, revision: 'sort-r', floors: [{ id: 'ground', name: 'Ground floor' }], rooms: [], breakers: [],
    points: [device('a', 'Alcove outlet', 'Outlet', 0.2), device('b', 'Bench light', 'Light', 0.5),
      device('c', 'Corner heater', 'Hardwired equipment', 0.8)],
  }, 'ground');
  await page.getByText('3 of 3 devices').waitFor();
  const names = () => page.locator('#points article h3').allTextContents();
  const sort = page.locator('#sort');
  const pin = id => page.locator('#map-pins [data-point="' + id + '"]');
  await page.locator('#filter-summary').click();
  await pin('b').click();
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await page.evaluate(() => {
    const viewport = document.querySelector('#map-viewport');
    viewport.scrollLeft = 30;
    window.mapBefore = {
      nodes: [...document.querySelectorAll('#map-pins *, #map-device-lists *')], scroll: viewport.scrollLeft,
    };
  });

  // No spotlight: the list reorders, and the very same map nodes keep their state.
  await sort.focus();
  assert.deepEqual(await names(), ['Alcove outlet', 'Bench light', 'Corner heater']);
  await sort.selectOption('kind');
  assert.deepEqual(await names(), ['Corner heater', 'Bench light', 'Alcove outlet']);
  assert.deepEqual(await page.evaluate(() => {
    const now = [...document.querySelectorAll('#map-pins *, #map-device-lists *')];
    const viewport = document.querySelector('#map-viewport');
    return {
      sameNodes: now.length === mapBefore.nodes.length && now.every((node, i) => node === mapBefore.nodes[i]),
      scrolled: viewport.scrollLeft > 0 && viewport.scrollLeft === mapBefore.scroll,
      zoom: document.querySelector('#zoom-level').textContent,
      focus: document.activeElement.id,
    };
  }), { sameNodes: true, scrolled: true, zoom: '150%', focus: 'sort' });
  assert.equal(await pin('b').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#record-b').getByText('Selected device', { exact: true }).count(), 1);

  // A spotlighted device that the filters hide: sorting removes its pin and explanation.
  await page.getByRole('searchbox', { name: 'Search devices' }).fill('outlet');
  assert.equal(await pin('b').count(), 0);
  await page.getByRole('button', { name: 'Show selected device on map', exact: true }).click();
  await pin('b').waitFor();
  const explanation = page.getByText(/visible for context even though it does not match the filters/);
  await explanation.waitFor();
  await sort.selectOption('name');
  assert.equal(await pin('b').count(), 0);
  assert.equal(await explanation.count(), 0);
  assert.equal(await pin('a').count(), 1);
  assert.deepEqual(await names(), ['Alcove outlet']);
});
