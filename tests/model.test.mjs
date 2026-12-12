import assert from 'node:assert/strict';
import test from 'node:test';
import { applyEdit, emptyDirectory, migrateLegacy, setFloorPlan, validate } from '../dist/model.js';
import { checkPlanDimensions, inspectPlanHeader, maxPlanFileBytes } from '../dist/plan-format.js';
import { query } from '../dist/query.js';
import { decodeBackup, exportBackup, hasNonDirectoryData, maxBackupBytes, replacementFromBackup } from '../dist/backup.js';
import { bulkAssign, deleteBreaker, previewBulk, previewDeleteBreaker } from '../dist/operations.js';

const breaker = { type: 'breaker', positions: [' 2 ', '4'], name: ' Reading nook ', panelLabel: ' OLD ',
  amps: null, poles: null };
const point = { type: 'point', kind: 'Outlet', name: 'West wall', floorId: 'ground', roomId: null,
  breakerId: null, confidence: 'inferred', evidence: '' };

test('migration keeps legacy IDs, revision, literal positions and inferred links', () => {
  const legacy = { revision: 'legacy-revision',
    breakers: [{ id: 'b', panelId: 'main', name: 'Study', position: 'A,B', amps: 15 }],
    outlets: [
      { id: 'p', name: 'West wall', floorId: 'ground', breakerId: 'b' },
      { id: 'q', name: 'East wall', floorId: 'ground', breakerId: null },
    ] };
  const migrated = migrateLegacy(legacy);
  assert.equal(migrated.revision, legacy.revision);
  assert.deepEqual(migrated.breakers[0], {
    id: 'b', panelId: 'main', name: 'Study', positions: ['A,B'], amps: 15, poles: null, panelLabel: null,
  });
  assert.deepEqual(migrated.points.map(p => [p.id, p.kind, p.assignment]), [
    ['p', 'Outlet', { breakerId: 'b', confidence: 'inferred', evidence: null }], ['q', 'Outlet', null],
  ]);
  assert.throws(() => migrateLegacy({ ...legacy, outlets: [{ ...legacy.outlets[0], breakerId: 'missing' }] }), /Unknown breaker/);
  assert.throws(() => migrateLegacy(migrated), /legacy/);
});

test('floor and room references remain valid and IDs survive edits', () => {
  const twoFloors = applyEdit(emptyDirectory(), { type: 'floor', name: 'Second floor' });
  const floorId = twoFloors.floors[1].id;
  const withRoom = applyEdit(twoFloors, { type: 'room', name: 'Loft', floorId });
  const roomId = withRoom.rooms[0].id;
  assert.throws(() => applyEdit(withRoom, { ...point, roomId }), /same floor/);
  assert.throws(() => applyEdit(withRoom, { type: 'room', name: 'Invalid', floorId: 'missing' }), /Unknown floor/);
  assert.throws(() => applyEdit(withRoom, { type: 'room', name: 'Move', floorId: 'ground', id: roomId }), /cannot change floors/);
  const device = applyEdit(withRoom, { ...point, floorId, roomId, kind: 'Light' });
  const id = device.points[0].id;
  const edited = applyEdit(device, { ...point, id, name: 'New name' });
  assert.equal(edited.points[0].id, id);
  assert.equal(edited.points[0].roomId, null);
  assert.equal(device.points[0].roomId, roomId);
  assert.notEqual(device.revision, edited.revision);
});

test('multiple positions, optional ratings and poles, and case-insensitive uniqueness', () => {
  const directory = applyEdit(emptyDirectory(), breaker);
  assert.deepEqual(directory.breakers[0].positions, ['2', '4']);
  assert.equal(directory.breakers[0].panelLabel, 'OLD');
  assert.equal(directory.breakers[0].amps, null);
  assert.equal(directory.breakers[0].poles, null);
  assert.throws(() => applyEdit(directory, { ...breaker, positions: [' 4 '] }), /in use/);
  assert.throws(() => applyEdit(directory, { ...breaker, positions: ['A', 'a'] }), /in use/);
  assert.throws(() => applyEdit(directory, { ...breaker, positions: [] }), /panel position/);
  for (const invalid of [0, -1, NaN, Infinity, '15', undefined]) {
    assert.throws(() => applyEdit(emptyDirectory(), { ...breaker, amps: invalid }), /rating/);
    assert.throws(() => applyEdit(emptyDirectory(), { ...breaker, poles: invalid }), /poles/);
  }
  assert.throws(() => applyEdit(emptyDirectory(), { ...breaker, poles: 1.5 }), /poles/);
});

test('shared circuits preserve evidence for the same breaker, but never transfer it to another', () => {
  let directory = applyEdit(emptyDirectory(), breaker);
  directory = applyEdit(directory, { ...breaker, positions: ['12'], name: 'Another' });
  directory = applyEdit(directory, { type: 'floor', name: 'Upstairs' });
  const [first, second] = directory.breakers;
  directory = applyEdit(directory, { ...point, breakerId: first.id, evidence: 'do not inherit', confidence: 'verified' });
  directory = applyEdit(directory, { ...point, breakerId: first.id, kind: 'Switch', floorId: directory.floors[1].id });
  const [firstPoint, secondPoint] = directory.points;
  assert.equal(firstPoint.assignment.confidence, 'inferred');
  assert.equal(firstPoint.assignment.evidence, null);
  assert.equal(secondPoint.assignment.breakerId, first.id);
  const edit = { ...point, id: firstPoint.id, confidence: 'verified', evidence: 'Observed' };
  directory = applyEdit(directory, { ...edit, breakerId: first.id });
  assert.equal(directory.points[0].assignment.confidence, 'verified');
  assert.equal(directory.points[0].assignment.evidence, 'Observed');
  directory = applyEdit(directory, { ...edit, breakerId: second.id });
  assert.deepEqual(directory.points[0].assignment, { breakerId: second.id, confidence: 'inferred', evidence: null });
  directory = applyEdit(directory, { ...edit, breakerId: null });
  assert.equal(directory.points[0].assignment, null);
  assert.throws(() => applyEdit(directory, { ...edit, breakerId: 'deleted' }), /Unknown breaker/);
  assert.throws(() => applyEdit(directory, { ...edit, id: 'deleted', breakerId: null }), /Record not found/);
});

test('search and filters combine and sort known values before unknown with deterministic secondary order', () => {
  let d = applyEdit(emptyDirectory(), breaker);
  d = applyEdit(d, { ...breaker, positions: ['10'], name: 'Hall' });
  d = applyEdit(d, { type: 'room', name: 'Office', floorId: 'ground' });
  d = applyEdit(d, { type: 'floor', name: 'Upstairs' });
  const [a, b] = d.breakers;
  const roomId = d.rooms[0].id;
  const floorId = d.floors[1].id;
  d = applyEdit(d, { ...point, name: 'Z fixture', breakerId: a.id, roomId });
  d = applyEdit(d, { ...point, name: 'B plug', breakerId: b.id, kind: 'Light', floorId });
  d = applyEdit(d, { ...point, name: 'A loose', kind: 'Other' });
  const view = (partial = {}) => query(d, {
    text: '', floor: '', room: '', kind: '', confidence: '', circuit: '', sort: 'name', ...partial,
  }).map(p => p.name);
  assert.deepEqual(view({ text: 'office old fixture', room: roomId, confidence: 'inferred', circuit: a.id }), ['Z fixture']);
  assert.deepEqual(view({ text: 'hall', floor: floorId, kind: 'Light' }), ['B plug']);
  assert.deepEqual(view({ room: 'none', circuit: 'none', confidence: 'unassigned' }), ['A loose']);
  assert.deepEqual(view({ sort: 'name' }), ['A loose', 'B plug', 'Z fixture']);
  assert.deepEqual(view({ sort: 'slot' }), ['Z fixture', 'B plug', 'A loose']);
  assert.deepEqual(view({ sort: 'room' }), ['Z fixture', 'A loose', 'B plug']);
  assert.deepEqual(view({ sort: 'confidence' }), ['B plug', 'Z fixture', 'A loose']);
  assert.deepEqual(view({ sort: 'kind' }), ['B plug', 'A loose', 'Z fixture']);
});

test('malformed current snapshots with illegal refs, duplicates or kinds are refused', () => {
  const directory = applyEdit(emptyDirectory(), point);
  const p = directory.points[0];
  for (const bad of [
    undefined, {}, { ...directory, schemaVersion: 9 }, { ...directory, floors: [] },
    { ...directory, points: [{ ...p, kind: 'Unknown' }] },
    { ...directory, points: [{ ...p, id: 'ground' }] },
    { ...directory, points: [{ ...p, floorId: 'wrong' }] },
    { ...directory, points: [{ ...p, roomId: 'wrong' }] },
  ]) assert.throws(() => validate(bad));
});


function bulkFixture() {
  let directory = applyEdit(emptyDirectory(), breaker);
  directory = applyEdit(directory, { ...breaker, name: 'Keep', positions: ['10'] });
  directory = applyEdit(directory, { type: 'floor', name: 'Upstairs' });
  const upstairs = directory.floors[1].id;
  const [bulk, keep] = directory.breakers;
  directory = applyEdit(directory, { ...point, name: 'Ground fixture' });
  directory = applyEdit(directory, { ...point, name: 'Upper fixture', floorId: upstairs });
  directory = applyEdit(directory, { ...point, name: 'Leave this', breakerId: keep.id });
  const [low, high, existing] = directory.points;
  directory = applyEdit(directory, { ...point, name: existing.name, id: existing.id,
    breakerId: keep.id, confidence: 'verified', evidence: 'Fictional evidence' });
  return { directory, low, high, existingId: existing.id, bulk, keep };
}

test('bulk preview is pure and conflicts reject the entire batch without overwriting verified evidence', () => {
  const { directory, low, high, existingId, bulk } = bulkFixture();
  const snapshot = structuredClone(directory);
  const ids = [high.id, existingId, low.id];
  const preview = previewBulk(directory, ids);
  assert.deepEqual(preview.points.map(row => row.id), [low.id, existingId, high.id]);
  assert.deepEqual(preview.conflicts.map(row => row.id), [existingId]);
  assert.throws(() => bulkAssign(directory, ids, bulk.id), /already assigned/);
  for (const invalid of [[], ['missing'], [low.id, low.id]]) {
    assert.throws(() => bulkAssign(directory, invalid, bulk.id), /existing devices/);
  }
  assert.throws(() => bulkAssign(directory, [low.id], 'missing'), /existing breaker/);
  assert.deepEqual(directory, snapshot);
});

test('cross-floor bulk assignment is atomic and starts inferred, leaving other assignments untouched', () => {
  const { directory, low, high, existingId, bulk } = bulkFixture();
  const next = bulkAssign(directory, [low.id, high.id], bulk.id);
  assert.notEqual(next.revision, directory.revision);
  for (const id of [low.id, high.id]) {
    assert.deepEqual(next.points.find(point => point.id === id).assignment,
      { breakerId: bulk.id, confidence: 'inferred', evidence: null });
    assert.equal(directory.points.find(point => point.id === id).assignment, null);
  }
  const existing = d => d.points.find(point => point.id === existingId).assignment;
  assert.deepEqual(existing(next), existing(directory));
});

test('delete preview retains exact linked points; confirmed deletion unassigns instead of removing devices', () => {
  const { directory, low, high, existingId, bulk, keep } = bulkFixture();
  const linked = bulkAssign(directory, [low.id, high.id], bulk.id);
  const snapshot = structuredClone(linked);
  const preview = previewDeleteBreaker(linked, bulk.id);
  assert.equal(preview.breaker.id, bulk.id);
  assert.deepEqual(preview.points.map(point => point.id), [low.id, high.id]);
  assert.deepEqual(linked, snapshot);
  const next = deleteBreaker(linked, bulk.id);
  assert.deepEqual(next.breakers, [keep]);
  assert.deepEqual(next.points.map(point => point.id), linked.points.map(point => point.id));
  assert.deepEqual(next.points.map(point => point.assignment?.breakerId ?? null), [null, null, keep.id]);
  assert.equal(next.points.find(point => point.id === existingId).assignment.confidence, 'verified');
  assert.throws(() => deleteBreaker(next, bulk.id), /not found/);
  const verifiedDeleted = deleteBreaker(linked, keep.id);
  assert.equal(verifiedDeleted.points.find(point => point.id === existingId).assignment, null);
});


test('directory backup v1 round-trips all record fields while refreshing the write revision', () => {
  const { directory, low, high, existingId, bulk } = bulkFixture();
  const linked = bulkAssign(directory, [high.id], bulk.id);
  const exported = exportBackup(linked);
  const decoded = decodeBackup(exported.text);
  assert.equal(decoded.version, 1);
  assert.equal(decoded.partial, false);
  assert.equal(Object.hasOwn(decoded.records, 'revision'), false);
  assert.equal(Object.hasOwn(decoded.records, 'schemaVersion'), false);
  const previous = emptyDirectory();
  const replaced = replacementFromBackup(previous, decoded);
  assert.notEqual(replaced.revision, previous.revision);
  assert.notEqual(replaced.revision, linked.revision);
  assert.deepEqual({ ...replaced, revision: linked.revision }, linked);
  assert.equal(replaced.points.find(p => p.id === low.id).assignment, null);
  assert.equal(replaced.points.find(p => p.id === high.id).assignment.confidence, 'inferred');
  assert.equal(replaced.points.find(p => p.id === existingId).assignment.evidence, 'Fictional evidence');
});

test('unknown format versions, malformed structures, invalid references and oversized backups are refused', () => {
  const { directory } = bulkFixture();
  const content = decodeBackup(exportBackup(directory).text);
  for (const invalid of [
    { ...content, format: 'different' },
    { ...content, version: 2 },
    { ...content, partial: null },
    { ...content, extra: 'not allowed' },
    { ...content, records: { ...content.records, schemaVersion: 2 } },
    { ...content, records: { ...content.records, floors: [] } },
    { ...content, records: { ...content.records, rooms: [null] } },
    { ...content, records: { ...content.records, breakers: [{ ...content.records.breakers[0], amps: -5 }] } },
    { ...content, records: { ...content.records, points: [{ ...content.records.points[0], floorId: 'absent' }] } },
    { ...content, records: { ...content.records, points: [{ ...content.records.points[0], kind: 'x'.repeat(1000) }] } },
    { ...content, records: { ...content.records, points: [{ ...content.records.points[0], planId: 'asset' }] } },
  ]) assert.throws(() => decodeBackup(JSON.stringify(invalid)));
  assert.throws(() => decodeBackup('<not JSON>'), /not valid backup JSON/);
  assert.throws(() => decodeBackup(' '.repeat(maxBackupBytes + 1)), /1 MB/);
  assert.throws(() => decodeBackup('ä'.repeat(maxBackupBytes / 2 + 1)), /1 MB/);
});

test('partial export omits unknown records and refuses replacement of a workspace that contains them', () => {
  const { directory } = bulkFixture();
  const unrelated = { ...directory, planAssets: [{ data: 'never include this', id: 'asset' }] };
  const withPlacement = {
    ...directory, points: directory.points.map(point => ({ ...point, placement: { x: 0.5, y: 0.3 } })),
  };
  for (const expanded of [unrelated, withPlacement]) {
    assert.equal(hasNonDirectoryData(expanded), true);
    const exported = exportBackup(expanded);
    const backup = decodeBackup(exported.text);
    assert.equal(exported.partial, true);
    assert.equal(backup.partial, true);
    assert.equal(exported.text.includes('planAssets'), false);
    assert.equal(exported.text.includes('never include this'), false);
    assert.equal(exported.text.includes('placement'), false);
    assert.throws(() => replacementFromBackup(expanded, backup), /cannot replace/);
    assert.deepEqual(replacementFromBackup(directory, backup).points, directory.points);
  }
  assert.equal(hasNonDirectoryData(directory), false);
});


function pngHeader(width, height) {
  const bytes = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

test('floor-plan header checks sniff format and bound bytes, decoded dimensions and frame reads', () => {
  assert.deepEqual(inspectPlanHeader(pngHeader(96, 60)), { type: 'image/png', width: 96, height: 60 });
  const jpegFrame = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 60, 0, 96, 1, 1, 0x11, 0]);
  assert.deepEqual(inspectPlanHeader(jpegFrame), { type: 'image/jpeg', width: 96, height: 60 });
  assert.throws(() => inspectPlanHeader(jpegFrame.subarray(0, 11)), /JPEG header/);
  assert.throws(() => inspectPlanHeader(pngHeader(0, 10)), /4,096/);
  assert.throws(() => inspectPlanHeader(pngHeader(4096, 4096)), /8 megapixels/);
  assert.throws(() => inspectPlanHeader(pngHeader(5000, 10)), /4,096/);
  assert.throws(() => inspectPlanHeader(Buffer.from('<svg></svg>')), /SVG and PDF/);
  assert.throws(() => inspectPlanHeader(Buffer.alloc(maxPlanFileBytes + 1)), /8 MiB/);
  assert.throws(() => checkPlanDimensions(2.5, 31), /4,096/);
});

test('both explicitly accepted plan replacement policies preserve all non-placement records', () => {
  const { directory } = bulkFixture();
  const plan = { blob: new Blob(['one'], { type: 'image/png' }), width: 40, height: 20 };
  const next = { blob: new Blob(['two'], { type: 'image/jpeg' }), width: 50, height: 30 };
  const withPlan = setFloorPlan(directory, 'ground', plan, null);
  assert.equal(directory.floors[0].plan, undefined);
  assert.equal(withPlan.floors[0].plan, plan);
  assert.throws(() => setFloorPlan(withPlan, 'ground', next, null), /placement/);
  assert.throws(() => setFloorPlan(withPlan, 'missing', next, 'clear'), /existing floor/);
  assert.throws(() => setFloorPlan(withPlan, 'ground', { ...next, blob: new Blob([]) }, 'keep'), /Invalid/);
  const forcedFutureData = { ...withPlan, points: withPlan.points.map(point => ({ ...point, placement: { x: 0.5, y: 0.5 } })) };
  assert.throws(() => setFloorPlan(forcedFutureData, 'ground', next, 'clear'), /safely update/);
  for (const choice of ['keep', 'clear']) {
    const updated = setFloorPlan(withPlan, 'ground', next, choice);
    assert.equal(withPlan.floors[0].plan, plan);
    assert.equal(updated.floors[0].plan, next);
    assert.notEqual(updated.revision, withPlan.revision);
    assert.deepEqual(updated.points, withPlan.points);
    assert.deepEqual(updated.rooms, withPlan.rooms);
    assert.deepEqual(updated.breakers, withPlan.breakers);
  }
  const renamed = applyEdit(withPlan, { type: 'floor', id: 'ground', name: 'Renamed' });
  assert.equal(renamed.floors[0].plan, plan);
  assert.equal(exportBackup(renamed).partial, true);
  assert.throws(() => replacementFromBackup(renamed, decodeBackup(exportBackup(directory).text)), /cannot replace/);
});
