import assert from 'node:assert/strict';
import test from 'node:test';
import { applyEdit, emptyDirectory, migrateLegacy, validate } from '../dist/model.js';
import { query } from '../dist/query.js';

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
