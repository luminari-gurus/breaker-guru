import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { chromium } from 'playwright-core';

const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png' };

// A replaced workspace can reuse a room ID for a different record. The
// transient remembered entry location must be cleared after a successful
// restore or erase, while cancels keep the ordinary room-walk convenience.
test('fictional reused-room-ID restore and erase reset the remembered entry location, cancels keep it', async t => {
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
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  context.setDefaultTimeout(5_000);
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
  t.after(() => assert.deepEqual(unexpected, []));

  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const dialog = name => page.getByRole('dialog', { name });
  const editor = dialog('Add device');
  const floorSelect = page.locator('#floor');
  const roomSelect = page.locator('#room');
  const selectedRoom = () => roomSelect.evaluate(el => el.selectedOptions[0]?.textContent ?? null);
  const openAddDevice = async () => {
    await button('Add device').click();
    await editor.waitFor();
  };

  // Fictional workspace where room ID r1 is the Kitchen. The incoming backup
  // below reuses r1 for a different fictional record, the Pantry.
  await page.goto(url + '/fixture');
  await page.evaluate(() => new Promise((resolve, reject) => {
    const data = {
      schemaVersion: 2,
      revision: 'entry-r',
      floors: [{ id: 'ground', name: 'Ground floor' }],
      rooms: [{ id: 'r1', floorId: 'ground', name: 'Kitchen' }],
      breakers: [],
      points: [],
    };
    const request = indexedDB.open('breaker-guru', 7);
    request.onupgradeneeded = () => request.result.createObjectStore('workspaces').put(data, 'sample');
    request.onsuccess = () => { request.result.close(); resolve(); };
    request.onerror = () => reject(request.error);
  }));
  await page.goto(url);
  await page.getByText('0 of 0 devices').waitFor();

  // Saving a new device in the Kitchen remembers that location for the next one.
  await openAddDevice();
  await page.locator('#name').fill('Hall lamp');
  await floorSelect.selectOption({ label: 'Ground floor' });
  await roomSelect.selectOption({ label: 'Kitchen · Ground floor' });
  await button('Save').click();
  await editor.waitFor({ state: 'hidden' });
  await page.getByText('Saved in this browser.', { exact: true }).waitFor();
  await openAddDevice();
  assert.equal(await floorSelect.inputValue(), 'ground');
  assert.equal(await roomSelect.inputValue(), 'r1');
  assert.equal(await selectedRoom(), 'Kitchen · Ground floor');
  await button('Cancel', editor).click();
  await editor.waitFor({ state: 'hidden' });

  // Download a full workspace backup, then reuse room ID r1 for the Pantry.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    button('Download full workspace backup').click(),
  ]);
  const wire = JSON.parse(await readFile(await download.path(), 'utf8'));
  const reusedRoom = wire.records.rooms.find(room => room.id === 'r1');
  assert.equal(reusedRoom.name, 'Kitchen');
  reusedRoom.name = 'Pantry';
  const reusedBytes = Buffer.from(JSON.stringify(wire));
  const chooseBackup = async () => {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      button('Choose backup file').click(),
    ]);
    await chooser.setFiles({ name: 'breaker-guru-workspace.json', mimeType: 'application/json', buffer: reusedBytes });
  };
  const preview = dialog('Replace this workspace?');

  // Cancelling the preview keeps the remembered Kitchen for the room walk.
  await chooseBackup();
  await preview.getByText('Rooms: 1 now → 1 after restore').waitFor();
  await button('Cancel', preview).click();
  await preview.waitFor({ state: 'hidden' });
  await openAddDevice();
  assert.equal(await roomSelect.inputValue(), 'r1');
  assert.equal(await selectedRoom(), 'Kitchen · Ground floor');
  await button('Cancel', editor).click();
  await editor.waitFor({ state: 'hidden' });

  // A successful restore replaces the workspace: r1 now means the Pantry, so
  // the remembered location must be forgotten instead of prefilled.
  await chooseBackup();
  await preview.getByText('Rooms: 1 now → 1 after restore').waitFor();
  await button('Replace workspace').click();
  await preview.waitFor({ state: 'hidden' });
  await page.getByText('Workspace restored in this browser.', { exact: true }).waitFor();
  await page.locator('#record-r1').getByText('Pantry').waitFor();
  await openAddDevice();
  assert.equal(await roomSelect.inputValue(), '');
  assert.equal(await selectedRoom(), 'No room');

  // The room walk still works in the restored workspace: saving in the Pantry
  // is remembered for the next device.
  await page.locator('#name').fill('Pantry lamp');
  await roomSelect.selectOption({ label: 'Pantry · Ground floor' });
  await button('Save').click();
  await editor.waitFor({ state: 'hidden' });
  await openAddDevice();
  assert.equal(await roomSelect.inputValue(), 'r1');
  assert.equal(await selectedRoom(), 'Pantry · Ground floor');
  await button('Cancel', editor).click();
  await editor.waitFor({ state: 'hidden' });

  // Cancelling the erase dialog keeps the remembered Pantry.
  const erase = dialog('Delete local workspace?');
  const confirmation = erase.getByRole('textbox', { name: 'Type DELETE to confirm' });
  await button('Delete local workspace').click();
  await erase.waitFor();
  await confirmation.fill('DELETE');
  await button('Cancel', erase).click();
  await erase.waitFor({ state: 'hidden' });
  await openAddDevice();
  assert.equal(await roomSelect.inputValue(), 'r1');
  assert.equal(await selectedRoom(), 'Pantry · Ground floor');
  await button('Cancel', editor).click();
  await editor.waitFor({ state: 'hidden' });

  // A confirmed erase also forgets the remembered location; with no records
  // left the entry form starts unassigned.
  await button('Delete local workspace').click();
  await erase.waitFor();
  await confirmation.fill('DELETE');
  await button('Delete workspace permanently').click();
  await erase.waitFor({ state: 'hidden' });
  await page.getByText('Local workspace deleted. Downloaded files were not changed.', { exact: true }).waitFor();
  await page.getByText('0 of 0 devices').waitFor();
  await openAddDevice();
  // Erase keeps the blank default floor but no rooms, so nothing is remembered.
  assert.equal(await floorSelect.inputValue(), 'ground');
  assert.equal(await roomSelect.inputValue(), '');
  assert.equal(await selectedRoom(), 'No room');
  await button('Cancel', editor).click();
  await editor.waitFor({ state: 'hidden' });
});