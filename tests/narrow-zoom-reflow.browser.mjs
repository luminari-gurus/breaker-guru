import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { chromium } from 'playwright-core';

const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png' };

// Issue #96: at narrow widths (320px/360px mobile and simulated 15px classic
// scrollbar widths 305px/345px), simulating 200% root text size (32px) must
// reflow naturally with zero document horizontal overflow, readable controls,
// unclipped actions, working keyboard focus, and intact #95 pin placement.
test('fictional narrow viewports reflow at normal and 200% simulated root text size without overflow', async t => {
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
  const png = await readFile('dist/breaker-guru-logo-display.png');
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());

  const unexpected = [];
  const staticPaths = new Set(['/', '/fixture', ...builtPaths]);
  const observe = context => {
    context.setDefaultTimeout(5_000);
    context.on('request', request => {
      const target = new URL(request.url());
      if (target.origin === url && staticPaths.has(target.pathname) &&
          request.method() === 'GET' && !target.search && request.postData() === null) return;
      if (target.protocol === 'blob:' && target.origin === url) return;
      unexpected.push(request.url());
    });
  };
  t.after(() => assert.deepEqual(unexpected, []));

  const fictionalSnapshot = {
    schemaVersion: 2,
    revision: 'narrow-zoom-96-r1',
    floors: [
      { id: 'ground', name: 'Ground floor' },
      { id: 'upper', name: 'Upstairs', sketch: { width: 1000, height: 750, rooms: [
        { roomId: 'r-loft', x: 60, y: 60, width: 420, height: 320 },
      ] } },
    ],
    rooms: [
      { id: 'r-kitchen', floorId: 'ground', name: 'Kitchen' },
      { id: 'r-utility', floorId: 'ground', name: 'Utility room' },
      { id: 'r-loft', floorId: 'upper', name: 'Loft' },
    ],
    breakers: [
      { id: 'b-1', panelId: 'main', positions: ['1'], name: 'Kitchen outlets', panelLabel: 'KITCHEN GFCI', amps: 20, poles: 1 },
      { id: 'b-2', panelId: 'main', positions: ['2', '4'], physicalSlots: [2, 4], name: 'Range and oven circuit', panelLabel: 'RANGE', amps: 40, poles: 2 },
    ],
    panelSettings: { roomId: 'r-utility', slotCount: 6, placement: { x: 0.9, y: 0.5 } },
    points: [
      { id: 'p-1', floorId: 'ground', roomId: 'r-kitchen', name: 'Island outlet', kind: 'Outlet',
        placement: { x: 0.4, y: 0.5 }, assignment: { breakerId: 'b-1', confidence: 'verified', evidence: 'Fictional check' } },
      { id: 'p-2', floorId: 'ground', roomId: 'r-kitchen', name: 'Pantry overhead light', kind: 'Light',
        placement: { x: 0.7, y: 0.3 }, assignment: { breakerId: 'b-1', confidence: 'inferred', evidence: null } },
      { id: 'p-3', floorId: 'ground', roomId: 'r-kitchen', name: 'Pantry wall switch', kind: 'Switch',
        switchDetails: { role: 'Single-pole', style: 'Toggle', targets: ['p-2'] },
        assignment: { breakerId: 'b-1', confidence: 'inferred', evidence: null } },
      { id: 'p-4', floorId: 'upper', roomId: 'r-loft', name: 'Loft desk outlet', kind: 'Outlet',
        assignment: null },
    ],
  };

  const seedPage = async context => {
    const page = await context.newPage();
    await page.goto(url + '/fixture');
    await page.evaluate(({ data, imageBytes }) => new Promise((resolve, reject) => {
      data.floors[0].plan = {
        blob: new Blob([Uint8Array.from(imageBytes)], { type: 'image/png' }),
        width: 96, height: 60,
      };
      const req = indexedDB.open('breaker-guru', 7);
      req.onupgradeneeded = () => req.result.createObjectStore('workspaces').put(data, 'sample');
      req.onsuccess = () => { req.result.close(); resolve(); };
      req.onerror = () => reject(req.error);
    }), { data: structuredClone(fictionalSnapshot), imageBytes: [...png] });
    await page.goto(url);
    await page.getByText('4 of 4 devices').waitFor();
    return page;
  };

  const measureLayout = async (page, rootFontSize) => {
    await page.evaluate(size => { document.documentElement.style.fontSize = size; }, rootFontSize);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    return page.evaluate(() => {
      const de = document.documentElement;
      const cw = de.clientWidth;
      const sw = de.scrollWidth;
      const bar = document.querySelector('header .bar');
      const sample = document.querySelector('header .sample');
      const rowHeads = [...document.querySelectorAll('.row-head')];
      const actionGroups = [...document.querySelectorAll('.breaker-actions')];
      const sections = ['#locations', '#panel-view', '#device-view', '#floor-plans', '#backup-tools']
        .map(sel => document.querySelector(sel));
      const controls = [...document.querySelectorAll('main button, main input, main select, main summary, header .sample')]
        .filter(el => el.offsetParent !== null && !el.closest('#map-viewport') && !el.closest('dialog:not([open])'));
      const clippedControls = controls.filter(el => {
        const s = getComputedStyle(el);
        return (s.overflowX === 'hidden' || s.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 1;
      });
      const actionButtons = actionGroups.flatMap(g => [...g.querySelectorAll('button')]).filter(b => b.offsetParent !== null);
      return {
        clientWidth: cw,
        scrollWidth: sw,
        innerWidth: window.innerWidth,
        docOverflow: sw - cw,
        barOverflow: bar.scrollWidth - bar.clientWidth,
        sampleRight: sample.getBoundingClientRect().right,
        maxSectionOverflow: Math.max(...sections.map(el => el.scrollWidth - el.clientWidth)),
        maxActionRight: Math.max(...actionGroups.map(el => el.getBoundingClientRect().right)),
        minHeadingWidth: Math.min(...rowHeads.map(el => el.querySelector('h3').getBoundingClientRect().width)),
        maxControlRight: Math.max(...controls.map(el => el.getBoundingClientRect().right)),
        clippedCount: clippedControls.length,
        minActionTargetH: Math.min(...actionButtons.map(el => el.getBoundingClientRect().height)),
        minActionTargetW: Math.min(...actionButtons.map(el => el.getBoundingClientRect().width)),
      };
    });
  };

  const assertZeroOverflow = (metrics, maxWidth, label) => {
    assert.ok(metrics.clientWidth <= maxWidth, `${label}: clientWidth ${metrics.clientWidth} <= ${maxWidth}`);
    assert.ok(metrics.innerWidth <= maxWidth, `${label}: innerWidth ${metrics.innerWidth} <= ${maxWidth}`);
    assert.equal(metrics.docOverflow, 0, `${label}: document horizontal overflow`);
    assert.ok(metrics.barOverflow <= 1, `${label}: header .bar overflow ${metrics.barOverflow}`);
    assert.ok(metrics.sampleRight <= metrics.clientWidth + 0.5, `${label}: .sample right ${metrics.sampleRight}`);
    assert.ok(metrics.maxSectionOverflow <= 1, `${label}: max section overflow ${metrics.maxSectionOverflow}`);
    assert.ok(metrics.maxActionRight <= metrics.clientWidth + 0.5, `${label}: .breaker-actions right ${metrics.maxActionRight}`);
    assert.ok(metrics.minHeadingWidth >= 100, `${label}: .row-head h3 width ${metrics.minHeadingWidth} >= 100`);
    assert.ok(metrics.maxControlRight <= metrics.clientWidth + 0.5, `${label}: control right ${metrics.maxControlRight}`);
    assert.equal(metrics.clippedCount, 0, `${label}: clipped controls`);
    assert.ok(metrics.minActionTargetW >= 44 && metrics.minActionTargetH >= 44, `${label}: >=44px action targets`);
  };

  // 1. Mobile viewports (320x568 and 360x740) at normal (16px) and 200% simulated root text size (32px).
  const mobileContext = await browser.newContext({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  observe(mobileContext);
  t.after(() => mobileContext.close());
  const mobilePage = await seedPage(mobileContext);

  for (const viewport of [{ width: 320, height: 568 }, { width: 360, height: 740 }]) {
    await mobilePage.setViewportSize(viewport);
    assertZeroOverflow(await measureLayout(mobilePage, ''), viewport.width, `${viewport.width}px mobile normal`);
    assertZeroOverflow(await measureLayout(mobilePage, '32px'), viewport.width, `${viewport.width}px mobile 200%`);
  }

  // 2. Classic-scrollbar widths (305x568 = 320-15 and 345x740 = 360-15), including expanded controls,
  // open #95 pin placement editor, open modal dialog, and keyboard focus restoration at 200% text size.
  const classicContext = await browser.newContext({ viewport: { width: 305, height: 568 } });
  observe(classicContext);
  t.after(() => classicContext.close());
  const classicPage = await seedPage(classicContext);

  for (const viewport of [{ width: 305, height: 568 }, { width: 345, height: 740 }]) {
    await classicPage.setViewportSize(viewport);
    assertZeroOverflow(await measureLayout(classicPage, ''), viewport.width, `${viewport.width}px classic normal`);
    assertZeroOverflow(await measureLayout(classicPage, '32px'), viewport.width, `${viewport.width}px classic 200%`);
  }

  // Expanded panels, bulk selection, device details, and #95 narrow pin placement at 305px classic-scrollbar + 200% zoom.
  await classicPage.setViewportSize({ width: 305, height: 568 });
  await classicPage.locator('#filter-summary').click();
  await classicPage.locator('#panel-layout-toggle').click();
  await classicPage.getByRole('button', { name: 'View details: Island outlet · Ground floor · Kitchen', exact: true }).click();
  await classicPage.locator('#points input[type="checkbox"]').first().check();

  // Keyboard activation of Move pin keeps #95 non-numeric focus and zero document/placement overflow at 200% zoom.
  const movePin = classicPage.getByRole('button', { name: 'Move pin: Island outlet · Ground floor · Kitchen', exact: true });
  await movePin.focus();
  await classicPage.keyboard.press('Enter');
  assert.equal(await classicPage.evaluate(() => document.activeElement?.id), 'placement-title');
  assert.equal(await classicPage.locator('#placement-title').evaluate(el => el.matches(':focus-visible')), true);
  assertZeroOverflow(await measureLayout(classicPage, '32px'), 305, '305px classic expanded + placement 200%');
  const placementCheck = await classicPage.evaluate(() => {
    const editor = document.querySelector('#placement-editor');
    const zoom = document.querySelector('#map-zoom-controls');
    return {
      editorOverflow: editor.scrollWidth - editor.clientWidth,
      zoomOverflow: zoom.scrollWidth - zoom.clientWidth,
    };
  });
  assert.equal(placementCheck.editorOverflow, 0);
  assert.equal(placementCheck.zoomOverflow, 0);
  await classicPage.getByRole('button', { name: 'Cancel pin edit', exact: true }).click();

  // Keyboard activation of breaker Edit opens modal without dialog/document overflow and restores focus on Escape.
  const editBreaker = classicPage.getByRole('button', { name: 'Edit breaker: 1 · Kitchen outlets', exact: true });
  await editBreaker.focus();
  await classicPage.keyboard.press('Enter');
  await classicPage.locator('#editor').waitFor({ state: 'visible' });
  const dialogMetrics = await classicPage.evaluate(() => {
    const dialog = document.querySelector('#editor');
    const de = document.documentElement;
    return {
      dialogOverflow: dialog.scrollWidth - dialog.clientWidth,
      docOverflow: de.scrollWidth - de.clientWidth,
      dialogRight: dialog.getBoundingClientRect().right,
      clientWidth: de.clientWidth,
    };
  });
  assert.equal(dialogMetrics.dialogOverflow, 0);
  assert.equal(dialogMetrics.docOverflow, 0);
  assert.ok(dialogMetrics.dialogRight <= dialogMetrics.clientWidth + 0.5);
  await classicPage.keyboard.press('Escape');
  await classicPage.locator('#editor').waitFor({ state: 'hidden' });
  assert.equal(await editBreaker.evaluate(el => document.activeElement === el), true);
});
