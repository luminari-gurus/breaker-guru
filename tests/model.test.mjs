import assert from 'node:assert/strict';
import test from 'node:test';
import { applyEdit, clearPlacement, emptyDirectory, floorLevel, migrateLegacy, removeFloorPlan, setBlankSketch, setFloorPlan, setPlacement, validate } from '../dist/model.js';
import { checkPlanDimensions, inspectPlanHeader, maxPlanFileBytes } from '../dist/plan-format.js';
import {
  formatPercent, percentPosition, placementPercentFields, pointOnImage, resolvePointerPinTarget,
} from '../dist/placement.js';
import { circuitView, resolveSelection, toggleCircuitSelection } from '../dist/circuits.js';
import { controllerGroups, setControllingSwitches, controlLinks, deleteSwitch, previewDeleteSwitch, setSwitchControls, targetGroups } from '../dist/switches.js';
import { panelCardProjection } from '../dist/panel-card.js';
import { panelPrintProjection } from '../dist/panel-print.js';
import { editSketchRoom } from '../dist/sketch-edit.js';
import { floorsFromTop, isometricRectangle, nextLevel, startingFloor } from '../dist/house-overview.js';
import { formatLength, parseLength, toUnits, widthToFit } from '../dist/room-scale.js';
import { scaleWidthFor, setSketchScale, zoomSketch } from '../dist/sketch-scale.js';
import { artboardHeight, artboardWidth, blankSketch, describeRoomSize, moveRoom, newSketchRoomLabel, resizeRoomCorner, resizeScaledRoom, sketchRoomChoices, validateRoomSketch } from '../dist/room-sketch.js';
import { panelLayout } from '../dist/panel-layout.js';
import { labelsMatchSlots, previewPanelEdit, proposedSlots, vacatedSlots } from '../dist/panel-edit.js';
import { applyPanelSettings, panelRoomChoices, setPanelPlacement } from '../dist/panel-config.js';
import {
  deviceLabels, floorChoices, localRoomLabels, locationLabel,
  roomActionLabels, roomChoices, unassignedRoomLabel,
} from '../dist/labels.js';
import { maxLayoutPosition } from '../dist/panel-positions.js';
import { decodePortableBackup, exportWorkspace, hasUnsupportedWorkspaceData, maxWorkspaceBackupBytes, maxWorkspaceImageBytes, projectWorkspaceBackup, replacementFromWorkspace, workspaceBackupCapacityWarning } from '../dist/workspace-backup.js';
import { backupFilename, backupFreshness, describeRecency, localDate, parseLastBackup } from '../dist/backup-recency.js';
import { staleTracker } from '../dist/revision-notice.js';
import { breakerName, byBreakerPosition, query } from '../dist/query.js';
import { roomSummaries, roomSummaryText, summarizeRoom } from '../dist/room-summary.js';
import { decodeBackup, exportBackup, hasNonDirectoryData, maxBackupBytes, replacementFromBackup } from '../dist/backup.js';
import {
  bulkAssign, deleteBreaker, deleteDevice, deleteFloor, deleteRoom, previewBulk, previewClearedEvidence,
  previewDeleteBreaker, previewDeleteDevice, previewDeleteFloor, previewDeleteRoom, previewRemoveFloorPlan,
  verifyAssignment,
} from '../dist/operations.js';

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

test('ordinary edits retain unknown record fields and refuse annotated lists on add or edit', () => {
  const room = { type: 'room', floorId: 'ground', name: 'Loft' };
  const directory = [room, breaker, point].reduce(applyEdit, emptyDirectory());
  for (const [rows, edit] of [
    ['floors', { type: 'floor' }], ['rooms', room], ['breakers', breaker], ['points', point],
  ]) {
    const data = structuredClone(directory);
    const record = data[rows][0];
    record.future = { label: 'Blue' };
    const rename = { ...edit, id: record.id, name: 'Renamed' };
    const edited = applyEdit(data, rename);
    assert.equal(edited[rows][0].name, 'Renamed');
    assert.deepEqual(edited[rows][0].future, record.future);
    assert.equal(hasUnsupportedWorkspaceData(edited), true);

    data[rows].futureIndex = { keep: true };
    const before = structuredClone(data);
    assert.throws(() => applyEdit(data, rename), /cannot safely edit this list/);
    assert.throws(() => applyEdit(data, { ...edit, name: 'Additional' }), /cannot safely edit this list/);
    assert.deepEqual(data, before);
  }
});

test('ordinary edits refuse lossy position, assignment and pin replacements', () => {
  const data = applyEdit(emptyDirectory(), breaker);
  const breakerId = data.breakers[0].id;
  data.breakers[0].positions.futureLayout = { keep: true };
  assert.throws(() => applyEdit(data, { ...breaker, id: breakerId }), /cannot safely edit these breaker positions/);

  const upstairs = applyEdit(data, { type: 'floor', name: 'Loft' });
  const placed = applyEdit(setBlankSketch(upstairs, 'ground', true), { ...point, breakerId });
  const device = placed.points[0];
  device.placement = { x: 0.2, y: 0.6, futureCalibration: true };
  const rename = { ...point, id: device.id, breakerId, name: 'East wall' };
  assert.deepEqual(applyEdit(placed, rename).points[0].placement, device.placement);
  assert.throws(() => applyEdit(placed, { ...rename, floorId: upstairs.floors[1].id }), /cannot safely remove this pin/);

  device.assignment.futureSource = 'Fixture';
  const before = structuredClone(placed);
  assert.throws(() => applyEdit(placed, rename), /cannot safely edit this device assignment/);
  assert.throws(() => applyEdit(placed, { ...rename, breakerId: null }), /cannot safely edit this device assignment/);
  assert.deepEqual(placed, before);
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

test('editor preview names the records a changed or unassigned breaker selection would clear', () => {
  let directory = applyEdit(emptyDirectory(), breaker);
  directory = applyEdit(directory, { ...breaker, positions: ['12'], name: 'Another' });
  const [first, second] = directory.breakers;
  directory = applyEdit(directory, { ...point, breakerId: first.id });
  const id = directory.points[0].id;
  directory = applyEdit(directory, { ...point, id, breakerId: first.id, confidence: 'verified', evidence: 'Observed' });

  // Reassignment and unassignment both warn, and both name the previous breaker.
  for (const next of [second.id, null]) {
    const loss = previewClearedEvidence(directory, id, next);
    assert.equal(loss?.breaker.id, first.id);
    assert.deepEqual(loss?.cleared, ['verified status', 'evidence note']);
  }
  // Switching back before saving, or keeping the recorded breaker, loses nothing.
  assert.equal(previewClearedEvidence(directory, id, first.id), null);
  // A device without a recorded assignment has nothing to warn about.
  assert.equal(previewClearedEvidence(directory, undefined, second.id), null);
  assert.equal(previewClearedEvidence(directory, 'missing', second.id), null);

  // Only the recorded parts are named: inferred links without evidence lose nothing.
  directory = applyEdit(directory, { ...point, id, breakerId: first.id, confidence: 'inferred', evidence: '' });
  assert.equal(previewClearedEvidence(directory, id, second.id), null);
  directory = applyEdit(directory, { ...point, id, breakerId: first.id, confidence: 'verified', evidence: '' });
  assert.deepEqual(previewClearedEvidence(directory, id, second.id)?.cleared, ['verified status']);
  directory = applyEdit(directory, { ...point, id, breakerId: first.id, confidence: 'inferred', evidence: 'Note only' });
  assert.deepEqual(previewClearedEvidence(directory, id, null)?.cleared, ['evidence note']);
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

test('verifying changes one inferred link and refuses unassigned, verified, or missing devices', () => {
  let directory = applyEdit(emptyDirectory(), breaker);
  const breakerId = directory.breakers[0].id;
  for (const name of ['Tested', 'Neighbor']) directory = applyEdit(directory, { ...point, name, breakerId });
  directory = applyEdit(directory, { ...point, name: 'Loose', breakerId: null });
  const [tested, neighbor, loose] = directory.points;
  const before = structuredClone(directory);
  const next = verifyAssignment(directory, tested.id, '  Fictional check ');
  assert.deepEqual(directory, before);
  assert.notEqual(next.revision, directory.revision);
  assert.deepEqual(next.points, [
    { ...tested, assignment: { breakerId, confidence: 'verified', evidence: 'Fictional check' } }, neighbor, loose,
  ]);
  assert.equal(verifyAssignment(directory, tested.id, ' ').points[0].assignment.evidence, null);
  assert.throws(() => verifyAssignment(directory, tested.id, 'x'.repeat(241)), /evidence/);
  assert.throws(() => verifyAssignment(directory, loose.id, ''), /Assign a breaker/);
  assert.throws(() => verifyAssignment(next, tested.id, ''), /already verified/);
  assert.throws(() => verifyAssignment(directory, 'missing', ''), /not found/);
});

test('switch targets group by location with the switch room first, then its floor', () => {
  let d = applyEdit(emptyDirectory(), { type: 'floor', name: 'Attic' });
  const attic = d.floors.find(floor => floor.name === 'Attic').id;
  for (const name of ['Den', 'Kitchen']) d = applyEdit(d, { type: 'room', name, floorId: 'ground' });
  const [den, kitchen] = d.rooms.map(room => room.id);
  const add = (name, roomId, kind = 'Light', floorId = 'ground') => {
    d = applyEdit(d, { ...point, name, kind, floorId, roomId, breakerId: null });
    return d.points.at(-1).id;
  };
  const kitchenSwitch = add('Kitchen switch', kitchen, 'Switch');
  const looseSwitch = add('Loose switch', null, 'Switch');
  add('Attic light', null, 'Light', attic);
  add('Porch light', null);
  add('Den lamp', den);
  add('Sink light', kitchen);
  add('Counter outlet', kitchen, 'Outlet');
  add('Mystery box', kitchen, 'Other');
  const ground = d.floors.find(floor => floor.id === 'ground').name;
  const view = id => targetGroups(d, id).map(group => [group.name, group.points.map(item => item.name)]);
  const kitchenGroup = [ground + ' · Kitchen', ['Counter outlet', 'Sink light']];
  const denGroup = [ground + ' · Den', ['Den lamp']];
  const looseGroup = [ground + ' · No room', ['Porch light']];
  const atticGroup = ['Attic · No room', ['Attic light']];
  assert.deepEqual(view(kitchenSwitch), [kitchenGroup, denGroup, looseGroup, atticGroup]);
  assert.deepEqual(view(looseSwitch), [looseGroup, denGroup, kitchenGroup, atticGroup]);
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
    ...directory, points: directory.points.map(point => ({ ...point, futureMarker: { x: 0.5, y: 0.3 } })),
  };
  for (const expanded of [unrelated, withPlacement]) {
    assert.equal(hasNonDirectoryData(expanded), true);
    const exported = exportBackup(expanded);
    const backup = decodeBackup(exported.text);
    assert.equal(exported.partial, true);
    assert.equal(backup.partial, true);
    assert.equal(exported.text.includes('planAssets'), false);
    assert.equal(exported.text.includes('never include this'), false);
    assert.equal(exported.text.includes('futureMarker'), false);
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


test('normalized placement math is invariant to zoom, viewport scrolling and image resizing', () => {
  assert.deepEqual(pointOnImage(110, 145, { left: 10, top: 20, width: 400, height: 250 }), { x: 0.25, y: 0.5 });
  assert.deepEqual(pointOnImage(-40, 225, { left: -240, top: -25, width: 800, height: 500 }), { x: 0.25, y: 0.5 });
  assert.deepEqual(pointOnImage(80, 70, { left: 20, top: 20, width: 60, height: 50 }), { x: 1, y: 1 });
  assert.equal(pointOnImage(81, 70, { left: 20, top: 20, width: 60, height: 50 }), null);
  assert.equal(pointOnImage(1, 1, { left: 0, top: 0, width: 0, height: 2 }), null);
  assert.equal(pointOnImage(NaN, 1, { left: 0, top: 0, width: 2, height: 2 }), null);
  assert.deepEqual(percentPosition(25, 99.5), { x: 0.25, y: 0.995 });
  assert.equal(percentPosition(-1, 0), null);
  assert.equal(percentPosition(0, 101), null);
});

test('valid placements survive same-floor edits, and moving floors never leaves a pin at wrong coordinates', () => {
  const { directory, low, high, bulk } = bulkFixture();
  const plan = { blob: new Blob(['test image'], { type: 'image/png' }), width: 40, height: 20 };
  const location = { x: 0.125, y: 0.75 };
  assert.throws(() => setPlacement(directory, low.id, location), /valid device location/);
  const withPlan = setFloorPlan(directory, 'ground', plan, null);
  assert.throws(() => setPlacement(withPlan, high.id, location), /valid device location/);
  assert.throws(() => setPlacement(withPlan, low.id, { x: 1.1, y: 0.3 }), /valid device location/);
  const placed = setPlacement(withPlan, low.id, location);
  assert.deepEqual(placed.points[0].placement, location);
  assert.notEqual(placed.revision, withPlan.revision);
  const renamed = applyEdit(placed, { ...point, id: low.id, name: 'Renamed', breakerId: bulk.id });
  assert.deepEqual(renamed.points[0].placement, location);
  const moved = applyEdit(renamed, { ...point, id: low.id, name: 'Renamed', floorId: high.floorId, breakerId: bulk.id });
  assert.equal(Object.hasOwn(moved.points[0], 'placement'), false);
  assert.throws(() => validate({ ...directory, points: [{ ...low, placement: location }] }), /within its floor plan or sketch/);
});

test('image replacement keeps or clears only that floor’s placements; partial export omits all pin data', () => {
  const { directory, low, high } = bulkFixture();
  const plan = { blob: new Blob(['test image'], { type: 'image/png' }), width: 40, height: 20 };
  const next = { blob: new Blob(['replacement'], { type: 'image/png' }), width: 15, height: 25 };
  let placed = setFloorPlan(directory, 'ground', plan, null);
  placed = setFloorPlan(placed, high.floorId, plan, null);
  placed = setPlacement(placed, low.id, { x: 0.15, y: 0.35 });
  placed = setPlacement(placed, high.id, { x: 0.65, y: 1 });
  const keep = setFloorPlan(placed, 'ground', next, 'keep');
  const clear = setFloorPlan(placed, 'ground', next, 'clear');
  assert.deepEqual(keep.points, placed.points);
  assert.equal(Object.hasOwn(clear.points[0], 'placement'), false);
  assert.deepEqual(clear.points[1], placed.points[1]);
  assert.deepEqual(clear.points.map(p => [p.id, p.floorId, p.name, p.assignment]),
    placed.points.map(p => [p.id, p.floorId, p.name, p.assignment]));
  const exported = exportBackup(keep);
  assert.equal(exported.partial, true);
  assert.equal(exported.text.includes('placement'), false);
  assert.throws(() => replacementFromBackup(keep, decodeBackup(exported.text)), /cannot replace/);
});


test('shared coverage distinguishes matching pins from total links, including off-floor and unplaced devices', () => {
  const { directory, low, high, existingId, bulk } = bulkFixture();
  const plan = { blob: new Blob(['image'], { type: 'image/png' }), width: 20, height: 20 };
  let next = setFloorPlan(directory, 'ground', plan, null);
  next = setFloorPlan(next, high.floorId, plan, null);
  next = bulkAssign(next, [low.id, high.id], bulk.id);
  next = setPlacement(next, low.id, { x: 0.2, y: 0.4 });
  const filters = { text: 'upper', floor: '', room: '', kind: '', confidence: '', circuit: '', sort: 'name' };
  const view = circuitView(next, { kind: 'device', id: low.id }, filters, 'ground');
  assert.equal(view.point.id, low.id);
  assert.equal(view.breaker.id, bulk.id);
  assert.equal(view.linked.length, 2);
  assert.deepEqual(view.floor, { id: 'ground', name: 'Ground floor', placed: 1, unplaced: 0, shown: 0 });
  assert.deepEqual(view.floors.find(f => f.id === high.floorId),
    { id: high.floorId, name: 'Upstairs', placed: 0, unplaced: 1, shown: 0 });
  assert.deepEqual([...view.visible], [high.id]);
  assert.equal(view.linked.some(p => p.id === existingId), false);
  assert.equal(circuitView(next, { kind: 'breaker', id: bulk.id }, { ...filters, text: '' }, 'ground').floor.shown, 1);
  next = applyEdit(next, { ...point, id: low.id, name: low.name, breakerId: null });
  assert.equal(resolveSelection(next, { kind: 'device', id: low.id }).breaker, undefined);
  assert.equal(circuitView(next, { kind: 'breaker', id: bulk.id }, filters, 'ground').floor.placed, 0);
  assert.equal(resolveSelection(next, { kind: 'breaker', id: 'missing' }).breaker, undefined);
});

test('circuit selection toggles off without inventing a recorded association', () => {
  const { directory, low, bulk, keep } = bulkFixture();
  const assigned = bulkAssign(directory, [low.id], bulk.id);
  assert.deepEqual(toggleCircuitSelection(assigned, null, bulk.id), { kind: 'breaker', id: bulk.id });
  assert.equal(toggleCircuitSelection(assigned, { kind: 'breaker', id: bulk.id }, bulk.id), null);
  assert.deepEqual(toggleCircuitSelection(assigned, { kind: 'breaker', id: bulk.id }, keep.id), { kind: 'breaker', id: keep.id });
  assert.equal(toggleCircuitSelection(assigned, { kind: 'device', id: low.id }, bulk.id), null);
  assert.deepEqual(toggleCircuitSelection(assigned, { kind: 'device', id: low.id }, keep.id), { kind: 'breaker', id: keep.id });
});


function switchFixture() {
  let { directory, low, high, keep } = bulkFixture();
  directory = applyEdit(directory, { ...point, id: high.id, name: high.name, kind: 'Light',
    floorId: high.floorId, breakerId: keep.id });
  directory = applyEdit(directory, { ...point, id: high.id, name: high.name, kind: 'Light',
    floorId: high.floorId, breakerId: keep.id, confidence: 'verified', evidence: 'Independent record' });
  directory = applyEdit(directory, { ...point, kind: 'Hardwired equipment', name: 'Hood' });
  const equipment = directory.points.at(-1);
  directory = applyEdit(directory, { ...point, kind: 'Other', name: 'Unknown fixture' });
  const other = directory.points.at(-1);
  directory = applyEdit(directory, { ...point, kind: 'Switch', name: 'North switch' });
  const north = directory.points.at(-1);
  directory = applyEdit(directory, { ...point, kind: 'Switch', name: 'South switch', floorId: high.floorId });
  const south = directory.points.at(-1);
  return { directory, low, high, equipment, other, north, south, keep };
}

test('switch edits refuse unknown controls and target metadata without dropping links', () => {
  const { directory, low, north } = switchFixture();
  const controls = { role: '3-way', style: null, targets: [low.id] };
  const mapped = setSwitchControls(directory, north.id, controls);
  for (const annotate of [
    data => { data.points.futureIndex = true; },
    data => { data.points.find(p => p.id === north.id).switchDetails.futureMode = 'blue'; },
    data => { data.points.find(p => p.id === north.id).switchDetails.targets.futureOrder = true; },
  ]) {
    const data = structuredClone(mapped);
    annotate(data);
    const before = structuredClone(data);
    assert.throws(() => setSwitchControls(data, north.id, { role: null, style: null, targets: [] }), /cannot safely edit/);
    assert.throws(() => deleteSwitch(data, north.id), /cannot safely edit/);
    assert.deepEqual(data, before);
  }
});

test('bulk assignment and verification preserve device fields and refuse annotated device lists', () => {
  const { directory, low, high, bulk } = bulkFixture();
  low.futureLabel = 'blue';
  const linked = bulkAssign(directory, [low.id], bulk.id);
  assert.equal(linked.points[0].futureLabel, 'blue');
  linked.points[0].assignment.futureNote = 'green';
  const verified = verifyAssignment(linked, low.id, 'Fixture');
  assert.equal(verified.points[0].assignment.futureNote, 'green');
  assert.equal(verified.points[0].assignment.confidence, 'verified');
  linked.points.futureIndex = true;
  const before = structuredClone(linked);
  assert.throws(() => bulkAssign(linked, [high.id], bulk.id), /cannot safely edit/);
  assert.throws(() => verifyAssignment(linked, low.id, 'Fixture'), /cannot safely edit/);
  assert.deepEqual(linked, before);
});

test('breaker deletion protects the removed record, lists and cleared assignments', () => {
  const { directory, low, bulk, keep } = bulkFixture();
  const linked = bulkAssign(directory, [low.id], bulk.id);
  for (const annotate of [
    data => { data.breakers.futureIndex = true; },
    data => { data.breakers[0].futureLabel = 'blue'; },
    data => { data.breakers[0].positions.futureLayout = true; },
    data => { data.points.futureIndex = true; },
    data => { data.points[0].assignment.futureNote = 'green'; },
  ]) {
    const data = structuredClone(linked);
    annotate(data);
    const before = structuredClone(data);
    assert.throws(() => deleteBreaker(data, bulk.id), /cannot safely/);
    assert.deepEqual(data, before);
  }
  linked.points[0].assignment.futureNote = 'green';
  assert.equal(deleteBreaker(linked, keep.id).points[0].assignment.futureNote, 'green');
});

test('plan replacement protects unknown image and pin data while allowing pins to be kept', async () => {
  const data = await backupFixture();
  const plan = data.floors[0].plan;
  const pin = data.points.find(p => p.floorId === 'ground' && p.placement);
  pin.placement.futureCalibration = true;
  assert.throws(() => setFloorPlan(data, 'ground', plan, 'clear'), /cannot safely clear/);
  const kept = setFloorPlan(data, 'ground', plan, 'keep');
  assert.equal(kept.points.find(p => p.id === pin.id).placement.futureCalibration, true);
  data.floors[0].plan = { ...plan, futureLayer: true };
  assert.throws(() => setFloorPlan(data, 'ground', plan, 'keep'), /cannot safely replace/);
});

test('device-side save replaces only incoming links and preserves switch and device metadata', () => {
  const { directory, north, south, high, low, equipment } = switchFixture();
  const a = setSwitchControls(directory, north.id, { role: '3-way', style: 'Dimmer', targets: [low.id, high.id] });
  const before = setSwitchControls(a, south.id, { role: null, style: 'Toggle', targets: [equipment.id] });
  const expected = structuredClone(before);
  const after = setControllingSwitches(before, high.id, [south.id]);
  assert.deepEqual(before, expected);
  assert.notEqual(after.revision, before.revision);
  expected.points.find(p => p.id === north.id).switchDetails.targets = [low.id];
  expected.points.find(p => p.id === south.id).switchDetails.targets.push(high.id);
  assert.deepEqual(after, { ...expected, revision: after.revision });
  assert.deepEqual(controllerGroups(before, high.id).flatMap(g => g.points.map(p => p.id)), [south.id, north.id]);
  const both = setControllingSwitches(directory, low.id, [north.id, south.id]);
  assert.equal(controlLinks(both, low.id).controlledBy.length, 2);
  assert.deepEqual(setControllingSwitches(both, low.id, []).points, directory.points);
});

test('invalid controller selections and unsupported edits fail without partial changes', () => {
  const { directory, north, south, high, other } = switchFixture();
  for (const id of [north.id, other.id, 'missing']) {
    assert.throws(() => setControllingSwitches(directory, id, []), /Choose/);
  }
  for (const ids of [[north.id, north.id], [high.id], [north.id, 'missing']]) {
    assert.throws(() => setControllingSwitches(directory, high.id, ids), /Choose/);
  }
  const mapped = setControllingSwitches(directory, high.id, [south.id]);
  mapped.points.find(p => p.id === south.id).switchDetails.future = true;
  const copy = structuredClone(mapped);
  assert.throws(() => setControllingSwitches(mapped, high.id, [north.id]), /cannot safely edit/);
  assert.deepEqual(mapped, copy);
  assert.deepEqual(setControllingSwitches(mapped, high.id, [north.id, south.id]).points.at(-1), copy.points.at(-1));
});

test('a many-to-many control graph is independent of assignments, wiring role and visible control style', () => {
  const { directory, low, high, equipment, north, south, keep } = switchFixture();
  const expected = new Map(directory.points.map(p => [p.id, p.assignment]));
  let mapped = setSwitchControls(directory, north.id, { role: '3-way', style: null,
    targets: [low.id, high.id, equipment.id] });
  mapped = setSwitchControls(mapped, south.id, { role: null, style: 'Dimmer', targets: [high.id] });
  assert.deepEqual(controlLinks(mapped, north.id).controls.map(device => device.id).sort(),
    [low.id, high.id, equipment.id].sort());
  assert.deepEqual(controlLinks(mapped, high.id).controlledBy.map(device => device.id), [north.id, south.id]);
  assert.equal(mapped.points.find(p => p.id === north.id).switchDetails.style, null);
  assert.equal(mapped.points.find(p => p.id === south.id).switchDetails.role, null);
  assert.deepEqual(new Map(mapped.points.map(p => [p.id, p.assignment])), expected);
  assert.deepEqual(mapped.points.find(p => p.id === high.id).assignment,
    { breakerId: keep.id, confidence: 'verified', evidence: 'Independent record' });
  assert.equal(mapped.points.find(p => p.id === low.id).assignment, null);
  const renamed = applyEdit(mapped, { ...point, id: north.id, name: 'Renamed', kind: 'Switch' });
  assert.deepEqual(renamed.points.find(p => p.id === north.id).switchDetails,
    mapped.points.find(p => p.id === north.id).switchDetails);
});

test('control graph rejects unsupported, missing, duplicate and self targets and cannot silently lose them on type edit', () => {
  const { directory, low, high, other, north, south } = switchFixture();
  for (const targets of [[north.id], [south.id], ['missing'], [other.id], [low.id, low.id]]) {
    assert.throws(() => setSwitchControls(directory, north.id, { role: null, style: null, targets }));
  }
  assert.throws(() => setSwitchControls(directory, high.id, { role: '4-way', style: 'Smart', targets: [low.id] }), /existing switch/);
  assert.throws(() => setSwitchControls(directory, north.id, { role: 'Dimmer', style: '4-way', targets: [] }), /Invalid switch/);
  const mapped = setSwitchControls(directory, north.id, { role: 'Other', style: null, targets: [low.id] });
  assert.throws(() => applyEdit(mapped, { ...point, id: low.id, kind: 'Other' }), /Remove an existing control link/);
  assert.throws(() => applyEdit(mapped, { ...point, id: north.id, kind: 'Other' }), /Clear its switch/);
  const cleared = setSwitchControls(mapped, north.id, { role: null, style: null, targets: [] });
  assert.equal(Object.hasOwn(cleared.points.find(p => p.id === north.id), 'switchDetails'), false);
  assert.doesNotThrow(() => applyEdit(cleared, { ...point, id: north.id, kind: 'Other' }));
});

test('delete preview is pure; confirmation removes only that switch and links with no impact on other records', () => {
  const { directory, low, high, north, south } = switchFixture();
  let mapped = setSwitchControls(directory, north.id, { role: null, style: null, targets: [low.id, high.id] });
  mapped = setSwitchControls(mapped, south.id, { role: null, style: null, targets: [high.id] });
  const snapshot = structuredClone(mapped);
  assert.equal(previewDeleteSwitch(mapped, north.id).controls.length, 2);
  assert.deepEqual(mapped, snapshot);
  const deleted = deleteSwitch(mapped, north.id);
  assert.deepEqual(deleted.points, snapshot.points.filter(p => p.id !== north.id));
  assert.deepEqual(controlLinks(deleted, high.id).controlledBy.map(p => p.id), [south.id]);
  assert.throws(() => deleteSwitch(deleted, low.id), /existing switch/);
  assert.throws(() => deleteSwitch(deleted, north.id), /existing switch/);
});

test('record-only backup keeps old switch rows but flags and guards newer switch settings or links', () => {
  const { directory, low, north } = switchFixture();
  const legacy = exportBackup(directory);
  assert.equal(legacy.partial, false);
  assert.equal(decodeBackup(legacy.text).records.points.find(p => p.id === north.id).kind, 'Switch');
  for (const data of [{ role: '4-way', style: null, targets: [] },
    { role: null, style: null, targets: [low.id] }]) {
    const mapped = setSwitchControls(directory, north.id, data);
    const partial = exportBackup(mapped);
    assert.equal(partial.partial, true);
    assert.equal(partial.text.includes('switchDetails'), false);
    assert.throws(() => replacementFromBackup(mapped, decodeBackup(legacy.text)), /cannot replace/);
  }
});


test('panel print projection orders slots naturally and only includes recorded breaker and device details', () => {
  let { directory, low, high, north, keep } = switchFixture();
  directory = applyEdit(directory, { type: 'room', name: 'Hall', floorId: high.floorId });
  directory = applyEdit(directory, {
    ...point, id: high.id, name: 'Hall light', kind: 'Light', floorId: high.floorId,
    roomId: directory.rooms[0].id, breakerId: keep.id, confidence: 'verified', evidence: 'PRIVATE-EVIDENCE',
  });
  directory = applyEdit(directory, { ...point, id: low.id, name: 'Low outlet', breakerId: keep.id });
  directory = applyEdit(directory, { ...breaker, positions: ['12', '11'], name: 'Spare', amps: 20 });
  directory = setSwitchControls(directory, north.id, { role: 'Single-pole', style: 'Toggle', targets: [low.id] });
  directory = setFloorPlan(directory, 'ground', {
    blob: new Blob(['PRIVATE-PLAN'], { type: 'image/png' }), width: 20, height: 20,
  }, null);
  directory = setPlacement(directory, low.id, { x: 0.5, y: 0.8 });
  const before = { ...directory, homeAddress: 'PRIVATE-HOME-ID' };
  const result = panelPrintProjection(before);
  assert.deepEqual(Object.keys(result), ['panel', 'breakers', 'unassigned', 'inferred']);
  assert.equal(result.panel, 'Main panel');
  assert.deepEqual(result.breakers.map(row => row.positions), [['2', '4'], ['10'], ['11', '12']]);
  assert.equal(result.breakers[0].amps, null);
  assert.equal(result.breakers[2].amps, 20);
  assert.deepEqual(Object.keys(result.breakers[1]), ['positions', 'label', 'panelLabel', 'amps', 'poles', 'devices']);
  assert.deepEqual(result.breakers[1].devices.map(({ name, floor, room, confidence }) => [name, floor, room, confidence]),
    [['Leave this', 'Ground floor', null, 'Verified'], ['Low outlet', 'Ground floor', null, 'Inferred'],
      ['Hall light', 'Upstairs', 'Hall', 'Verified']]);
  assert.deepEqual(Object.keys(result.breakers[1].devices[0]), ['name', 'kind', 'floor', 'room', 'confidence']);
  assert.equal(result.unassigned, before.points.length - 3);
  assert.equal(result.inferred, 1);
  const serialized = JSON.stringify(result);
  for (const absent of [
    'PRIVATE-EVIDENCE', 'Independent record', 'PRIVATE-PLAN', 'PRIVATE-HOME-ID', 'North switch', 'Single-pole',
    'revision', 'breakerId', 'roomId', 'placement', 'switchDetails',
  ]) assert.equal(serialized.includes(absent), false, absent);
});

test('an empty print directory does not claim live electrical status or invent breakers', () => {
  assert.deepEqual(panelPrintProjection(emptyDirectory()), {
    panel: 'Main panel', breakers: [], unassigned: 0, inferred: 0,
  });
});

test('the panel-door card follows the layout, lists each circuit once, and keeps the print allowlist', () => {
  const load = (name, breakerId, confidence = 'verified', extra = {}) => ({
    id: name, floorId: 'ground', roomId: null, name, kind: 'Light',
    assignment: { breakerId, confidence, evidence: 'PRIVATE-EVIDENCE' }, ...extra,
  });
  const record = (id, positions, extra = {}) => ({
    id, panelId: 'main', positions, name: id, panelLabel: null, amps: null, poles: null, ...extra,
  });
  const directory = {
    ...emptyDirectory(), homeAddress: 'PRIVATE-HOME-ID',
    rooms: [{ id: 'utility', floorId: 'ground', name: 'Utility room' }],
    panelSettings: { roomId: 'utility', slotCount: 9 },
    recordedEmptySlots: [6],
    breakers: [record('Range', ['Top left'], { physicalSlots: [1, 3], amps: 40 }), record('Dryer', ['2', '4']),
      record('A', ['5']), record('B', ['05']), record('Odd label', ['X1', '30'])],
    points: [
      ...Array.from({ length: 8 }, (_, index) => load('Lamp ' + index, 'Dryer', index % 7 ? 'verified' : 'inferred')),
      load('Oven', 'Range', 'verified', { roomId: 'utility' }), load('Bell', 'Odd label'),
      { ...load('PRIVATE-UNASSIGNED', ''), assignment: null },
    ],
  };
  const card = panelCardProjection(directory);
  assert.equal(card.location, 'Utility room · Ground floor');
  assert.equal(card.slotCount, 9);
  assert.equal(card.rows.length, 5);
  const [first, second, third, , last] = card.rows;
  assert.deepEqual(first.odd, { kind: 'circuit', slots: [1, 3], suggested: false, enteredLabels: ['Top left'],
    circuit: { label: 'Range', amps: 40, listedAt: null, moreDevices: 0, moreInferred: 0,
      areas: [{ area: 'Utility room', devices: [{ name: 'Oven', inferred: false }] }] } });
  assert.equal(second.odd, null, 'The linked pair covers its lower slot.');
  assert.equal(first.even.suggested, true);
  assert.deepEqual(first.even.circuit.areas[0].devices.map(device => device.inferred), [true, false, false, false, false, false]);
  assert.deepEqual([first.even.circuit.moreDevices, first.even.circuit.moreInferred], [2, 1],
    'Only inferred links among the omitted devices are counted.');
  assert.deepEqual(second.even.circuit, { label: 'Dryer', amps: null, listedAt: 2, areas: [], moreDevices: 0, moreInferred: 0 });
  assert.deepEqual([third.odd, third.even], [{ kind: 'conflict', slots: [5] }, { kind: 'empty', slots: [6] }]);
  assert.deepEqual([last.odd, last.even], [{ kind: 'blank', slots: [9] }, { kind: 'none' }]);
  assert.deepEqual(card.others.map(({ enteredLabels, circuit }) => [enteredLabels, circuit.label]),
    [[['5'], 'A'], [['05'], 'B'], [['30', 'X1'], 'Odd label']]);
  assert.equal(card.others[2].circuit.areas[0].devices[0].name, 'Bell');
  assert.deepEqual([card.unassigned, card.inferred], [1, 2]);
  assert.doesNotMatch(JSON.stringify(card), /PRIVATE|breakerId|roomId|evidence/);
  assert.deepEqual(panelCardProjection(emptyDirectory()), {
    panel: 'Main panel', location: null, slotCount: null, rows: [], others: [], unassigned: 0, inferred: 0,
  });
});

const fixtureImageDecoder = async blob => {
  const { width, height } = inspectPlanHeader(new Uint8Array(await blob.arrayBuffer()));
  return { blob, width, height };
};

async function backupFixture() {
  const { directory, low, high, north } = switchFixture();
  const image = { blob: new Blob([pngHeader(96, 60)], { type: 'image/png' }), width: 96, height: 60 };
  let data = setFloorPlan(directory, 'ground', image, null);
  data = setFloorPlan(data, high.floorId, image, null);
  data = setPlacement(data, low.id, { x: 0.33, y: 0.85 });
  data = setPlacement(data, high.id, { x: 0.5, y: 0 });
  data = setSwitchControls(data, north.id, { role: '3-way', style: 'Dimmer', targets: [low.id, high.id] });
  return data;
}

test('full workspace format transfers two image dimensions, pins, switches and links with new revisions', async () => {
  const data = await backupFixture();
  assert.equal(hasUnsupportedWorkspaceData(data), false);
  const wire = await exportWorkspace(data);
  const backup = await decodePortableBackup(wire, fixtureImageDecoder);
  assert.equal(backup.kind, 'workspace');
  const next = replacementFromWorkspace(emptyDirectory(), backup);
  assert.notEqual(next.revision, data.revision);
  assert.deepEqual(next.points, data.points);
  assert.deepEqual(next.rooms, data.rooms);
  assert.deepEqual(next.breakers, data.breakers);
  assert.deepEqual(next.floors.map(f => [f.id, f.plan.width, f.plan.height, f.plan.blob.type]),
    data.floors.map(f => [f.id, 96, 60, 'image/png']));
  assert.deepEqual(new Uint8Array(await next.floors[0].plan.blob.arrayBuffer()), new Uint8Array(pngHeader(96, 60)));
  assert.equal(wire.includes('revision'), false);
  const legacy = await decodePortableBackup(exportBackup(data).text, fixtureImageDecoder);
  assert.equal(legacy.kind, 'directory');
  assert.equal(legacy.backup.partial, true);
});

function sizedPlan(bytes, width = 96, height = 60) {
  const data = Buffer.alloc(bytes);
  pngHeader(width, height).copy(data);
  return { blob: new Blob([data], { type: 'image/png' }), width, height };
}

test('projected full-backup capacity matches export limits, including replacement and encoding overhead', async () => {
  const small = { blob: new Blob([pngHeader(96, 60)], { type: 'image/png' }), width: 96, height: 60 };
  const twoFloors = applyEdit(emptyDirectory(), { type: 'floor', name: 'Upper floor' });
  const upperId = twoFloors.floors[1].id;
  let eligible = setFloorPlan(twoFloors, 'ground', small, null);
  eligible = setFloorPlan(eligible, upperId, small, null);
  const eligibleProjection = await projectWorkspaceBackup(eligible);
  const eligibleWire = await exportWorkspace(eligible);
  assert.equal(eligibleProjection.canExport, true);
  assert.equal(eligibleProjection.exceedsImageLimit, false);
  assert.equal(eligibleProjection.exceedsFileLimit, false);
  assert.equal(eligibleProjection.imageBytes, small.blob.size * 2);
  assert.equal(eligibleProjection.encodedBytes, new TextEncoder().encode(eligibleWire).byteLength);
  assert.equal(workspaceBackupCapacityWarning(eligibleProjection), null);

  const maxStored = 16 * 1024 * 1024;
  const eightMiB = 8 * 1024 * 1024;
  let encodedOver = setFloorPlan(twoFloors, 'ground', sizedPlan(maxStored), null);
  encodedOver = setFloorPlan(encodedOver, upperId, sizedPlan(eightMiB), null);
  const encodedProjection = await projectWorkspaceBackup(encodedOver);
  assert.equal(encodedProjection.imageBytes, maxWorkspaceImageBytes);
  assert.equal(encodedProjection.exceedsImageLimit, false);
  assert.equal(encodedProjection.exceedsFileLimit, true);
  assert.equal(encodedProjection.canExport, false);
  assert.ok(encodedProjection.encodedBytes > maxWorkspaceBackupBytes);
  await assert.rejects(() => exportWorkspace(encodedOver), /32 MiB/);
  const encodedWarning = workspaceBackupCapacityWarning(encodedProjection);
  assert.match(encodedWarning, /unable to download a complete backup/);
  assert.match(encodedWarning, /encoded full backup/);
  assert.match(encodedWarning, /32 MiB file limit/);
  assert.match(encodedWarning, /Cancel to leave this floor/);
  assert.match(encodedWarning, /directory-only backup is not a complete workspace backup/);

  const threeFloors = applyEdit(twoFloors, { type: 'floor', name: 'Attic' });
  const atticId = threeFloors.floors[2].id;
  let aggregateOver = setFloorPlan(threeFloors, 'ground', sizedPlan(maxStored), null);
  aggregateOver = setFloorPlan(aggregateOver, upperId, sizedPlan(eightMiB), null);
  const beforeAdd = aggregateOver;
  aggregateOver = setFloorPlan(aggregateOver, atticId, sizedPlan(1), null);
  const aggregateProjection = await projectWorkspaceBackup(aggregateOver);
  assert.equal(aggregateProjection.imageBytes, maxWorkspaceImageBytes + 1);
  assert.equal(aggregateProjection.exceedsImageLimit, true);
  assert.equal(aggregateProjection.canExport, false);
  assert.equal(aggregateProjection.encodedBytes, null);
  await assert.rejects(() => exportWorkspace(aggregateOver), /24 MiB/);
  const aggregateWarning = workspaceBackupCapacityWarning(aggregateProjection);
  assert.match(aggregateWarning, /24 MiB full-backup image limit/);
  assert.match(aggregateWarning, /25165825 bytes/);
  assert.match(aggregateWarning, /choose a smaller image or remove another floor's plan/);

  let withLarge = setFloorPlan(twoFloors, 'ground', sizedPlan(maxStored), null);
  withLarge = setFloorPlan(withLarge, upperId, small, null);
  assert.equal((await projectWorkspaceBackup(withLarge)).canExport, true);
  const withAttic = applyEdit(withLarge, { type: 'floor', name: 'Attic' });
  const addedOver = setFloorPlan(withAttic, withAttic.floors[2].id, sizedPlan(eightMiB), null);
  assert.equal((await projectWorkspaceBackup(addedOver)).canExport, false);
  assert.equal(withAttic.floors[2].plan, undefined);
  assert.equal((await projectWorkspaceBackup(withAttic)).canExport, true);
  await exportWorkspace(withAttic);

  const replacedSmaller = setFloorPlan(encodedOver, upperId, small, 'keep');
  const restored = await projectWorkspaceBackup(replacedSmaller);
  assert.equal(restored.canExport, true);
  await exportWorkspace(replacedSmaller);

  const replacedLarger = setFloorPlan(withLarge, upperId, sizedPlan(eightMiB), 'keep');
  const lost = await projectWorkspaceBackup(replacedLarger);
  assert.equal(lost.canExport, false);
  await assert.rejects(() => exportWorkspace(replacedLarger), /32 MiB/);
  assert.equal(withLarge.floors.find(floor => floor.id === upperId).plan.blob.size, small.blob.size);

  assert.equal(beforeAdd.floors.find(floor => floor.id === atticId).plan, undefined);
  assert.equal((await projectWorkspaceBackup(beforeAdd)).imageBytes, maxWorkspaceImageBytes);
  assert.equal(beforeAdd.floors.find(floor => floor.id === 'ground').plan.blob.size, maxStored);
});

test('full-backup projection treats the exact 32 MiB file limit and keep/clear replacement as export does', async () => {
  const maxStored = 16 * 1024 * 1024;
  let exact = applyEdit(emptyDirectory(), { type: 'floor', name: 'Upper floor' });
  exact = setFloorPlan(exact, 'ground', sizedPlan(maxStored), null);
  exact = setFloorPlan(exact, exact.floors[1].id, sizedPlan(8388330), null);
  exact = applyEdit(exact, { type: 'floor', id: 'ground', name: 'Ground floorX' });
  const exactProjection = await projectWorkspaceBackup(exact);
  assert.equal(exactProjection.encodedBytes, maxWorkspaceBackupBytes);
  assert.equal(exactProjection.canExport, true);
  assert.equal(new TextEncoder().encode(await exportWorkspace(exact)).byteLength, maxWorkspaceBackupBytes);

  const over = applyEdit(exact, { type: 'floor', id: 'ground', name: 'Ground floorXY' });
  const overProjection = await projectWorkspaceBackup(over);
  assert.equal(overProjection.encodedBytes, maxWorkspaceBackupBytes + 1);
  assert.equal(overProjection.canExport, false);
  await assert.rejects(() => exportWorkspace(over), /32 MiB/);

  const small = { blob: new Blob([pngHeader(96, 60)], { type: 'image/png' }), width: 96, height: 60 };
  let placed = applyEdit(emptyDirectory(), {
    type: 'point', kind: 'Outlet', name: 'West wall', floorId: 'ground', roomId: null,
    breakerId: null, confidence: 'inferred', evidence: '',
  });
  placed = applyEdit(placed, { type: 'floor', name: 'Upper floor' });
  placed = setFloorPlan(placed, 'ground', small, null);
  placed = setFloorPlan(placed, placed.floors[1].id, sizedPlan(maxStored), null);
  placed = setPlacement(placed, placed.points[0].id, { x: 0.25, y: 0.5 });
  const keep = setFloorPlan(placed, 'ground', sizedPlan(8388208), 'keep');
  const clear = setFloorPlan(placed, 'ground', sizedPlan(8388208), 'clear');
  const keepProjection = await projectWorkspaceBackup(keep);
  const clearProjection = await projectWorkspaceBackup(clear);
  assert.equal(keepProjection.canExport, false);
  assert.equal(clearProjection.canExport, true);
  assert.ok(keepProjection.encodedBytes > maxWorkspaceBackupBytes);
  assert.ok(clearProjection.encodedBytes <= maxWorkspaceBackupBytes);
  await assert.rejects(() => exportWorkspace(keep), /32 MiB/);
  await exportWorkspace(clear);
  assert.equal(placed.floors[0].plan.blob.size, small.blob.size);
});

test('full workspace restore rejects invalid formats, image bytes, dims and links before replacement', async () => {
  const data = await backupFixture();
  const wire = JSON.parse(await exportWorkspace(data));
  const floors = wire.records.floors;
  const corruptImage = plan => ({ ...wire, records: {
    ...wire.records, floors: [{ ...floors[0], plan: { ...floors[0].plan, ...plan } }, floors[1]],
  } });
  for (const invalid of [
    { ...wire, version: 8 },
    { ...wire, records: { ...wire.records, workspaceSecret: 'unknown' } },
    corruptImage({ width: 0 }),
    corruptImage({ width: 90 }),
    corruptImage({ type: 'image/svg+xml' }),
    corruptImage({ type: 'image/jpeg' }),
    corruptImage({ bytes: 1 }),
    corruptImage({ bytes: 16 * 1024 * 1024 + 1 }),
    corruptImage({ data: '!' + floors[0].plan.data.slice(1) }),
    { ...wire, records: { ...wire.records, points: [{ ...wire.records.points[0], floorId: 'missing' }] } },
  ]) await assert.rejects(() => decodePortableBackup(JSON.stringify(invalid), fixtureImageDecoder));
  await assert.rejects(() => decodePortableBackup(JSON.stringify(wire), async () => { throw new Error('bad pixels'); }), /decoded/);
  await assert.rejects(() => decodePortableBackup(' '.repeat(maxWorkspaceBackupBytes + 1), fixtureImageDecoder), /32 MiB/);
});

test('unrecognized metadata in records, placements, images or switch links cannot be dropped by full backups', async () => {
  const data = await backupFixture();
  for (const mutated of [
    { ...data, workspaceSecret: 'unknown' },
    { ...data, floors: [{ ...data.floors[0], plan: { ...data.floors[0].plan, other: 3 } }, data.floors[1]] },
    { ...data, points: data.points.map(p => p.placement ? { ...p, placement: { ...p.placement, zone: 3 } } : p) },
    { ...data, points: data.points.map(p => p.switchDetails ? { ...p, switchDetails: { ...p.switchDetails, kind: 'future' } } : p) },
  ]) {
    assert.equal(hasUnsupportedWorkspaceData(mutated), true);
    await assert.rejects(() => exportWorkspace(mutated), /cannot safely handle/);
    assert.throws(() => replacementFromWorkspace(mutated, { kind: 'workspace', version: 2, directory: data }), /cannot safely handle/);
  }
});


test('nested array metadata survives structured cloning but is never treated as a complete directory backup', async () => {
  const { directory } = bulkFixture();
  const undiscovered = structuredClone(directory);
  undiscovered.breakers[0].positions.futureSettings = { placementHint: 'not in this file format' };
  const persisted = structuredClone(undiscovered);
  assert.deepEqual(persisted.breakers[0].positions.futureSettings,
    { placementHint: 'not in this file format' });
  const projected = exportBackup(persisted);
  assert.equal(projected.partial, true);
  assert.equal(projected.text.includes('futureSettings'), false);
  assert.throws(() => replacementFromBackup(persisted, decodeBackup(exportBackup(directory).text)), /cannot replace/);
  assert.equal(hasUnsupportedWorkspaceData(persisted), true);
  await assert.rejects(() => exportWorkspace(persisted), /cannot safely handle/);
  const old = await decodePortableBackup(exportBackup(directory).text, fixtureImageDecoder);
  assert.equal(old.kind, 'directory');
  assert.deepEqual(old.backup.records.breakers[0].positions, directory.breakers[0].positions);
});


const layoutFixture = (id, positions, props = {}) => ({
  id, panelId: 'main', name: id, positions, panelLabel: null, amps: null, poles: null, ...props,
});

test('physical panel pairs odd/even positions, keeps blanks and preserves literal records', () => {
  const odd = layoutFixture('Study', ['1', '05'], { panelLabel: 'Reading nook', amps: 15, poles: 2 });
  const even = layoutFixture('Outdoor', ['6']);
  const directory = { ...emptyDirectory(), breakers: [even, odd] };
  const original = structuredClone(directory);
  assert.deepEqual(panelLayout(directory), { rows: [
    { kind: 'pair', odd: { position: 1, kind: 'recorded', entry: { breaker: odd, label: '1' } },
      even: { position: 2, kind: 'blank' } },
    { kind: 'pair', odd: { position: 3, kind: 'blank' }, even: { position: 4, kind: 'blank' } },
    { kind: 'pair', odd: { position: 5, kind: 'recorded', entry: { breaker: odd, label: '05' } },
      even: { position: 6, kind: 'recorded', entry: { breaker: even, label: '6' } } },
  ], fallback: [] });
  assert.deepEqual(directory, original);
  assert.deepEqual(panelLayout(emptyDirectory()), { rows: [], fallback: [] });
});

test('physical panel surfaces conflicts and nonstandard positions instead of guessing', () => {
  const primary = layoutFixture('First', ['2', '4', '04', 'A-1', '2.0', '0', '+3', '１']);
  const duplicate = layoutFixture('Second', ['02', '99999999999999999999']);
  const { rows, fallback } = panelLayout({ ...emptyDirectory(), breakers: [primary, duplicate] });
  assert.deepEqual(rows, [
    { kind: 'pair', odd: { position: 1, kind: 'blank' }, even: { position: 2, kind: 'conflict' } },
    { kind: 'pair', odd: { position: 3, kind: 'blank' }, even: { position: 4, kind: 'conflict' } },
  ]);
  assert.deepEqual(fallback.filter(item => item.reason === 'conflict').map(item => [item.breaker.id, item.label]),
    [['First', '2'], ['Second', '02'], ['First', '4'], ['First', '04']]);
  assert.deepEqual(new Set(fallback.filter(item => item.reason === 'nonstandard').map(item => item.label)),
    new Set(['A-1', '2.0', '0', '+3', '１']));
  assert.deepEqual(fallback.filter(item => item.reason === 'outside').map(item => item.label), ['99999999999999999999']);
});

test('sparse panel labels do not sprawl and unshown positions are still listed', () => {
  const edge = layoutFixture('Edge', [String(maxLayoutPosition - 1), String(maxLayoutPosition + 1)]);
  const layout = panelLayout({ ...emptyDirectory(), breakers: [edge] });
  assert.deepEqual(layout.rows, [
    { kind: 'gap', from: 1, through: maxLayoutPosition - 2 },
    { kind: 'pair', odd: { position: maxLayoutPosition - 1, kind: 'recorded',
      entry: { breaker: edge, label: String(maxLayoutPosition - 1) } },
      even: { position: maxLayoutPosition, kind: 'blank' } },
  ]);
  assert.deepEqual(layout.fallback, [{ breaker: edge, label: String(maxLayoutPosition + 1), reason: 'outside' }]);
});


function panelRecordsFixture() {
  const linked = layoutFixture('Panel pair', ['North side'], { physicalSlots: [1, 3], poles: null, amps: 30 });
  const contender = layoutFixture('Existing literal', ['01', '2', 'Odd desk', '20'], { poles: 2 });
  const directory = { ...emptyDirectory(), breakers: [linked, contender], recordedEmptySlots: [2] };
  return { directory, linked, contender };
}

test('explicit panel placements and reservations win over label projections without losing records', () => {
  const { directory, linked, contender } = panelRecordsFixture();
  validate(directory);
  const baseline = structuredClone(directory);
  const { rows, fallback } = panelLayout(directory);
  assert.deepEqual(rows.slice(0, 2), [
    { kind: 'pair', odd: { position: 1, kind: 'positioned', breaker: linked, slots: [1, 3] },
      even: { position: 2, kind: 'empty' } },
    { kind: 'pair', odd: { position: 3, kind: 'positioned', breaker: linked, slots: [1, 3] },
      even: { position: 4, kind: 'blank' } },
  ]);
  assert.deepEqual(fallback, [
    { breaker: contender, label: '01', reason: 'explicit' },
    { breaker: contender, label: '2', reason: 'explicit' },
    { breaker: contender, label: 'Odd desk', reason: 'nonstandard' },
  ]);
  assert.deepEqual(directory, baseline);
  assert.equal(linked.poles, null);
});

test('physical reservations reject overlapping, nonadjacent, wrong-column, out-of-range and noninteger slots', () => {
  const { directory, linked, contender } = panelRecordsFixture();
  for (const physicalSlots of [[], [0], [43], [1.1], ['1'], [1, 2], [1, 5], [3, 1], [1, 3, 5], [2]]) {
    assert.throws(() => validate({ ...directory, breakers: [{ ...linked, physicalSlots }, contender] }),
      /whole-number slots|physical slot|already recorded/, String(physicalSlots));
  }
  for (const recordedEmptySlots of [[], [0], [43], [2.1], ['2'], [2, 2], [3]]) {
    assert.throws(() => validate({ ...directory, recordedEmptySlots }), /whole-number slots|already recorded/);
  }
  assert.throws(() => validate({
    ...directory, breakers: [linked, { ...contender, physicalSlots: [3, 5] }],
  }), /Slot 3|slot 3/);
  validate({ ...directory, breakers: [{ ...linked, physicalSlots: [40, 42] }, contender] });
  validate({ ...directory, breakers: [{ ...linked, physicalSlots: [42] }, contender] });
});

test('ordinary label/rating edits preserve layout, and deletion frees only that breaker footprint', () => {
  let { directory, linked } = panelRecordsFixture();
  directory = applyEdit(directory, { ...point, breakerId: linked.id });
  const before = directory.points[0];
  const edited = applyEdit(directory, { ...breaker, id: linked.id, name: 'New name',
    positions: ['Panel note B'], amps: 20, poles: 1, panelLabel: 'Label updated' });
  assert.equal(breakerName(edited.breakers[0]), 'Panel note B · New name');
  assert.deepEqual(edited.breakers[0].physicalSlots, [1, 3]);
  assert.deepEqual(edited.recordedEmptySlots, [2]);
  assert.deepEqual(edited.points[0], before);
  const { breakers: printBreakers } = panelPrintProjection(edited);
  const printed = printBreakers.find(record => record.label === 'New name');
  assert.deepEqual(printed.positions, ['Panel note B']);
  assert.equal(printed.amps, 20);
  assert.equal(Object.hasOwn(printed, 'physicalSlots'), false);
  const deleted = deleteBreaker(edited, linked.id);
  assert.deepEqual(deleted.recordedEmptySlots, [2]);
  assert.equal(deleted.points[0].id, before.id);
  assert.equal(deleted.points[0].assignment, null);
  assert.equal(panelLayout(deleted).rows[0].odd.kind, 'recorded');
});

test('full panel annotations round-trip; legacy full/directory restore cannot erase those records', async () => {
  const { directory } = panelRecordsFixture();
  const wire = JSON.parse(await exportWorkspace(directory));
  assert.equal(wire.version, 7);
  const decoded = await decodePortableBackup(JSON.stringify(wire), fixtureImageDecoder);
  assert.deepEqual(decoded.directory.breakers, directory.breakers);
  assert.deepEqual(decoded.directory.recordedEmptySlots, [2]);
  const v2 = await decodePortableBackup(JSON.stringify({ ...wire, version: 2 }), fixtureImageDecoder);
  assert.deepEqual(v2.directory.breakers, directory.breakers);
  assert.deepEqual(v2.directory.recordedEmptySlots, [2]);
  const restored = replacementFromWorkspace(emptyDirectory(), decoded);
  assert.deepEqual(restored.breakers, directory.breakers);
  assert.deepEqual(restored.recordedEmptySlots, [2]);
  const older = JSON.parse(await exportWorkspace(emptyDirectory()));
  older.version = 1;
  const olderDecoded = await decodePortableBackup(JSON.stringify(older), fixtureImageDecoder);
  assert.equal(replacementFromWorkspace(emptyDirectory(), olderDecoded).breakers.length, 0);
  assert.throws(() => replacementFromWorkspace(restored, olderDecoded), /older workspace backup cannot replace/);
  // A current full archive with zero annotations can replace them deliberately.
  older.version = 2;
  const currentEmpty = await decodePortableBackup(JSON.stringify(older), fixtureImageDecoder);
  assert.equal(replacementFromWorkspace(restored, currentEmpty).recordedEmptySlots, undefined);
  assert.throws(() => replacementFromBackup(restored, decodeBackup(exportBackup(emptyDirectory()).text)), /cannot replace/);
  const { text, partial } = exportBackup(restored);
  assert.equal(partial, true);
  assert.doesNotMatch(text, /physicalSlots|recordedEmptySlots/);
  assert.deepEqual(decodeBackup(text).records.breakers.map(b => b.positions), directory.breakers.map(b => b.positions));

  for (const legacyWire of [
    { ...wire, version: 1 },
    { ...wire, version: 1, records: { ...wire.records, recordedEmptySlots: undefined } },
  ]) await assert.rejects(() => decodePortableBackup(JSON.stringify(legacyWire), fixtureImageDecoder), /Invalid workspace backup records/);
  const invalid = structuredClone(wire);
  invalid.records.recordedEmptySlots = [3];
  await assert.rejects(() => decodePortableBackup(JSON.stringify(invalid), fixtureImageDecoder), /invalid records/);
});

test('unknown data attached to panel slot arrays is never silently exported or restored', async () => {
  for (const field of ['empty', 'position']) {
    const { directory } = panelRecordsFixture();
    const slots = field === 'empty' ? directory.recordedEmptySlots : directory.breakers[0].physicalSlots;
    slots.futureMetadata = { marker: 'future' };
    const persisted = structuredClone(directory);
    assert.equal(hasUnsupportedWorkspaceData(persisted), true);
    await assert.rejects(() => exportWorkspace(persisted), /slots|positions/);
    assert.throws(() => replacementFromWorkspace(persisted,
      { kind: 'workspace', version: 2, directory: emptyDirectory() }), /cannot safely handle/);
  }
});


test('panel edits preview conflict reasons and advisory labels without moving other breakers', () => {
  const { directory, linked, contender } = panelRecordsFixture();
  assert.throws(() => previewPanelEdit(directory, { kind: 'breaker', breakerId: contender.id, slots: [3, 5] }),
    /Slot 3 is already recorded for Panel pair/);
  assert.throws(() => previewPanelEdit(directory, { kind: 'breaker', breakerId: contender.id, slots: [2] }),
    /Slot 2 is marked empty/);
  assert.throws(() => previewPanelEdit(directory, { kind: 'empty', slot: 1, marked: true }),
    /Slot 1 is already recorded for Panel pair/);
  assert.throws(() => previewPanelEdit(directory, { kind: 'empty', slot: 42.5, marked: true }), /Enter a slot/);
  assert.throws(() => previewPanelEdit(directory, { kind: 'breaker', breakerId: 'unknown', slots: null }), /existing breaker/);
  assert.throws(() => previewPanelEdit(directory, { kind: 'breaker', breakerId: linked.id, slots: [41, 43] }),
    /start a linked pair from 1 to 40/);
  const snapshot = structuredClone(directory);
  const reserved = previewPanelEdit(directory, { kind: 'empty', slot: 20, marked: true });
  assert.deepEqual(reserved.displaced.map(item => [item.breaker.id, item.label]), [[contender.id, '20']]);
  assert.equal(reserved.next.breakers, directory.breakers);
  const moved = previewPanelEdit(directory, { kind: 'breaker', breakerId: linked.id, slots: [18, 20] });
  assert.deepEqual(moved.displaced.map(item => [item.breaker.id, item.label]), [[contender.id, '20']]);
  assert.equal(moved.next.breakers[1], contender);
  assert.deepEqual(directory, snapshot);
});

test('clearing and changing panel slots preserve all labels, existing links, and unrelated observations', () => {
  const { directory, linked, contender } = panelRecordsFixture();
  const linkedDevices = applyEdit(directory, { ...point, breakerId: linked.id });
  const noChange = { next: null, displaced: [] };
  assert.deepEqual(previewPanelEdit(linkedDevices, { kind: 'breaker', breakerId: contender.id, slots: null }), noChange);
  assert.deepEqual(previewPanelEdit(linkedDevices, { kind: 'breaker', breakerId: linked.id, slots: [1, 3] }), noChange);
  assert.deepEqual(previewPanelEdit(linkedDevices, { kind: 'empty', slot: 2, marked: true }), noChange);
  const clear = previewPanelEdit(linkedDevices, { kind: 'breaker', breakerId: linked.id, slots: null });
  assert.equal(Object.hasOwn(clear.next.breakers[0], 'physicalSlots'), false);
  assert.equal(breakerName(clear.next.breakers[0]), breakerName(linked));
  assert.equal(clear.next.breakers[0].amps, linked.amps);
  assert.equal(clear.next.points, linkedDevices.points);
  assert.equal(clear.next.recordedEmptySlots, linkedDevices.recordedEmptySlots);
  assert.equal(clear.next.revision, linkedDevices.revision, 'A preview is not a new storage revision.');
  const placed = previewPanelEdit(linkedDevices, { kind: 'breaker', breakerId: linked.id, slots: [3] });
  assert.deepEqual(placed.next.breakers[0].physicalSlots, [3], 'The breaker can reuse part of its own footprint.');
  const cleared = previewPanelEdit(placed.next, { kind: 'empty', slot: 2, marked: false });
  assert.equal(Object.hasOwn(cleared.next, 'recordedEmptySlots'), false);
  assert.equal(cleared.next.breakers, placed.next.breakers);
  assert.equal(cleared.next.points, placed.next.points);
  assert.deepEqual(previewPanelEdit(cleared.next, { kind: 'empty', slot: 2, marked: false }), noChange);
  assert.equal(panelLayout(cleared.next).rows[0].even.kind, 'recorded', 'Clearing the observation restores the label suggestion.');
});


test('panel edits refuse to discard unknown IndexedDB fields attached to the breaker array', () => {
  const { directory, linked } = panelRecordsFixture();
  directory.breakers.futureLayout = { marker: 'not addressed by the current editor' };
  const persisted = structuredClone(directory);
  validate(persisted);
  assert.equal(hasUnsupportedWorkspaceData(persisted), true);
  for (const slots of [[5, 7], null]) {
    assert.throws(() => previewPanelEdit(persisted, { kind: 'breaker', breakerId: linked.id, slots }),
      /breaker data this version cannot safely edit/);
  }
  const marked = previewPanelEdit(persisted, { kind: 'empty', slot: 4, marked: true }).next;
  assert.equal(marked.breakers, persisted.breakers);
  assert.deepEqual(marked.breakers.futureLayout, directory.breakers.futureLayout);
  assert.equal(hasUnsupportedWorkspaceData(marked), true);
});


const sketchRect = (roomId, fields = {}) => ({ roomId, x: 100, y: 150, width: 250, height: 230, ...fields });

test('sketch geometry validates the fixed artboard, bounded rectangles and same-floor room IDs', () => {
  const rect = sketchRect('r');
  validateRoomSketch({ ...blankSketch(), rooms: [rect] });
  for (const shape of [
    { ...blankSketch(), width: 999 },
    { ...blankSketch(), rooms: [rect, rect] },
    { ...blankSketch(), rooms: [sketchRect('r', { width: 9 })] },
    { ...blankSketch(), rooms: [sketchRect('r', { x: 750, width: 251 })] },
    { ...blankSketch(), rooms: [sketchRect('r', { y: 740, height: 40 })] },
    { ...blankSketch(), rooms: [sketchRect('r', { x: -1 })] },
    { ...blankSketch(), rooms: [sketchRect('r', { y: 1.5 })] },
    { ...blankSketch(), rooms: [sketchRect('r', { future: 1 })] },
    { ...blankSketch(), rooms: Array.from({ length: 101 }, (_, i) => sketchRect('r' + i)) },
  ]) assert.throws(() => validateRoomSketch(shape), /fixed artboard/);
  const directory = { ...emptyDirectory(), floors: [
    { id: 'ground', name: 'Ground floor', sketch: { ...blankSketch(), rooms: [rect] } },
    { id: 'other', name: 'Other' },
  ], rooms: [{ id: 'r', floorId: 'other', name: 'Other-room label' }] };
  assert.throws(() => validate(directory), /same floor/);
  assert.throws(() => validate({ ...directory, rooms: [] }), /same floor/);
});

async function mixedSketchFixture() {
  let directory = applyEdit(await backupFixture(), { type: 'floor', name: 'Fictional sketch' });
  const floorId = directory.floors.at(-1).id;
  directory = applyEdit(directory, { type: 'room', floorId, name: 'Workshop' });
  const roomId = directory.rooms.at(-1).id;
  directory = applyEdit(directory, { ...point, floorId, roomId, name: 'Sketch outlet', breakerId: directory.breakers[0].id });
  return { directory, floorId, roomId, pointId: directory.points.at(-1).id };
}

test('blank sketches and independent pins leave neighboring image plans and their links unchanged', async () => {
  const { directory, floorId, pointId } = await mixedSketchFixture();
  const initial = setBlankSketch(directory, floorId, true);
  assert.deepEqual(initial.floors.at(-1).sketch, { width: artboardWidth, height: artboardHeight, rooms: [] });
  assert.equal(initial.floors[0], directory.floors[0]);
  assert.equal(initial.points, directory.points);
  assert.equal(setBlankSketch(initial, floorId, false).floors.at(-1).sketch, undefined);
  assert.throws(() => setBlankSketch(initial, floorId, true), /blank floor/);
  assert.throws(() => setBlankSketch(initial, 'ground', true), /blank floor/);
  assert.throws(() => setFloorPlan(initial, floorId, initial.floors[0].plan, null), /without a room sketch/);
  const placed = setPlacement(initial, pointId, { x: 0.64, y: 0.21 });
  assert.deepEqual(placed.points.at(-1).assignment, directory.points.at(-1).assignment);
  assert.throws(() => setBlankSketch(placed, floorId, false), /without rooms or pins/);
  const foreign = structuredClone(directory);
  foreign.floors.future = { futureData: true };
  assert.throws(() => setBlankSketch(foreign, floorId, true), /cannot safely edit/);
});

test('current and v3 full backups transfer sketches and still refuse lossy legacy replacement', async () => {
  const { directory, floorId, roomId, pointId } = await mixedSketchFixture();
  const blank = setBlankSketch(directory, floorId, true);
  const filled = {
    ...blank, floors: blank.floors.map(floor => floor.id === floorId
      ? { ...floor, sketch: { ...floor.sketch, rooms: [sketchRect(roomId)] } } : floor),
  };
  assert.throws(() => setBlankSketch(filled, floorId, false), /without rooms or pins/);
  const pinned = setPlacement(filled, pointId, { x: 0.67, y: 0.29 });
  const resized = { ...pinned, floors: pinned.floors.map(floor => floor.id === floorId
    ? { ...floor, sketch: { ...floor.sketch, rooms: [sketchRect(roomId, { x: 300, width: 500 })] } } : floor) };
  validate(resized);
  assert.equal(resized.points, pinned.points);
  assert.equal(resized.floors[0], pinned.floors[0]);
  const text = await exportWorkspace(resized);
  const parsed = await decodePortableBackup(text, fixtureImageDecoder);
  const restored = replacementFromWorkspace(emptyDirectory(), parsed);
  assert.equal(parsed.version, 7);
  const v3 = await decodePortableBackup(JSON.stringify({ ...JSON.parse(text), version: 3 }), fixtureImageDecoder);
  assert.deepEqual(v3.directory.floors.at(-1).sketch, resized.floors.at(-1).sketch);
  assert.deepEqual(restored.floors.at(-1).sketch, resized.floors.at(-1).sketch);
  assert.deepEqual(restored.points, pinned.points);
  assert.deepEqual(restored.floors.slice(0, 2).map(floor => [floor.id, floor.plan.width, floor.plan.height, floor.plan.blob.type]),
    resized.floors.slice(0, 2).map(floor => [floor.id, floor.plan.width, floor.plan.height, floor.plan.blob.type]));
  const oldWire = JSON.parse(await exportWorkspace(directory));
  for (const version of [1, 2]) {
    const old = await decodePortableBackup(JSON.stringify({ ...oldWire, version }), fixtureImageDecoder);
    assert.equal(old.version, version);
    assert.throws(() => replacementFromWorkspace(blank, old), /older workspace backup cannot replace room sketches/);
    await assert.rejects(() => decodePortableBackup(JSON.stringify({ ...JSON.parse(text), version }), fixtureImageDecoder),
      /Invalid room sketch/);
  }
  assert.throws(() => replacementFromBackup(blank, decodeBackup(exportBackup(directory).text)), /cannot replace/);
  const partial = exportBackup(resized);
  assert.equal(partial.partial, true);
  assert.doesNotMatch(partial.text, /"sketch":/);
  const corrupted = JSON.parse(text);
  corrupted.records.floors.at(-1).plan = corrupted.records.floors[0].plan;
  await assert.rejects(() => decodePortableBackup(JSON.stringify(corrupted), fixtureImageDecoder), /Invalid room sketch/);
  const foreign = structuredClone(resized);
  foreign.floors.at(-1).sketch.rooms.future = true;
  assert.equal(hasUnsupportedWorkspaceData(foreign), true);
  assert.throws(() => replacementFromWorkspace(foreign, parsed), /cannot safely handle/);
});


test('placing or moving a pin cannot erase unknown IndexedDB point or placement fields', async () => {
  const { directory, floorId, pointId } = await mixedSketchFixture();
  const mixed = setPlacement(setBlankSketch(directory, floorId, true), pointId, { x: 0.56, y: 0.72 });
  const imagePointId = mixed.points.find(point => point.placement && point.floorId === 'ground').id;
  const arrayAnnotated = structuredClone(mixed);
  arrayAnnotated.points.futureIndex = { ordinal: 7 };
  const storedArray = structuredClone(arrayAnnotated);
  validate(storedArray);
  assert.equal(hasUnsupportedWorkspaceData(storedArray), true);
  for (const id of [pointId, imagePointId]) {
    assert.throws(() => setPlacement(storedArray, id, { x: 0.4, y: 0.3 }), /pin data this version cannot safely edit/);
  }
  assert.deepEqual(storedArray.points.futureIndex, { ordinal: 7 });
  await assert.rejects(() => exportWorkspace(storedArray), /cannot safely handle/);

  const pinAnnotated = structuredClone(mixed);
  pinAnnotated.points.find(point => point.id === pointId).placement.futureCalibration = { frozen: true };
  const storedPin = structuredClone(pinAnnotated);
  validate(storedPin);
  assert.throws(() => setPlacement(storedPin, pointId, { x: 0.12, y: 0.4 }), /pin data this version cannot safely edit/);
  const movedImage = setPlacement(storedPin, imagePointId, { x: 0.12, y: 0.4 });
  assert.deepEqual(movedImage.points.find(point => point.id === pointId).placement,
    { x: 0.56, y: 0.72, futureCalibration: { frozen: true } });
  assert.deepEqual(movedImage.points.find(point => point.id === imagePointId).placement, { x: 0.12, y: 0.4 });
  assert.equal(hasUnsupportedWorkspaceData(movedImage), true);
  await assert.rejects(() => exportWorkspace(movedImage), /cannot safely handle/);
});


test('adding, renaming, moving and removing a sketch rectangle never changes pins, assignment or another floor', async () => {
  const { directory, floorId, roomId, pointId } = await mixedSketchFixture();
  const pinned = setPlacement(setBlankSketch(directory, floorId, true), pointId, { x: 0.35, y: 0.25 });
  const bounds = { x: 140, y: 80, width: 240, height: 200 };
  const created = editSketchRoom(pinned, floorId, {
    kind: 'draw', create: true, roomId: 'created-room', name: '  Reading corner ', bounds,
  });
  assert.deepEqual(created.rooms.at(-1), { id: 'created-room', floorId, name: 'Reading corner' });
  assert.deepEqual(created.floors.at(-1).sketch.rooms, [{ roomId: 'created-room', ...bounds }]);
  const drawn = editSketchRoom(created, floorId, {
    kind: 'draw', create: false, roomId, name: 'Marked workshop', bounds,
  });
  const movedBounds = { x: 520, y: 50, width: 375, height: 250 };
  const moved = editSketchRoom(drawn, floorId, {
    kind: 'draw', create: false, roomId, name: 'Marked workshop', bounds: movedBounds,
  });
  assert.deepEqual(moved.floors.at(-1).sketch.rooms[1], { roomId, ...movedBounds });
  const removed = editSketchRoom(moved, floorId, { kind: 'remove', roomId });
  assert.deepEqual(removed.floors.at(-1).sketch.rooms, [{ roomId: 'created-room', ...bounds }]);
  assert.equal(removed.rooms.find(room => room.id === roomId).name, 'Marked workshop');
  assert.equal(removed.rooms, moved.rooms);
  for (const next of [created, drawn, moved, removed]) {
    assert.equal(next.floors[0], pinned.floors[0]);
    assert.equal(next.points, pinned.points);
    assert.equal(next.breakers, pinned.breakers);
    assert.notEqual(next.revision, pinned.revision);
  }
  assert.throws(() => editSketchRoom(removed, floorId, { kind: 'remove', roomId }), /rectangle on this sketch/);
  assert.throws(() => editSketchRoom(removed, 'ground', { kind: 'remove', roomId }), /floor with a room sketch/);
  assert.throws(() => editSketchRoom(removed, floorId, {
    kind: 'draw', create: false, roomId, name: 'Marked workshop', bounds: { ...bounds, x: 800 },
  }), /within|inside the artboard/);
  assert.throws(() => editSketchRoom(removed, floorId, {
    kind: 'draw', create: true, roomId, name: 'Conflicting room ID', bounds,
  }), /choose an existing room/i);
});

test('sketch rewrites fail closed on unknown target geometry and preserve compatible unrelated data', async () => {
  const { directory, floorId, roomId } = await mixedSketchFixture();
  const floorData = setBlankSketch(directory, floorId, true);
  const draw = { kind: 'draw', create: false, roomId, name: 'Workshop', bounds: { x: 120, y: 60, width: 150, height: 180 } };
  const drawn = editSketchRoom(floorData, floorId, draw);
  const original = structuredClone(drawn);
  const floors = structuredClone(drawn);
  floors.floors.future = { preserved: true };
  assert.throws(() => editSketchRoom(structuredClone(floors), floorId, draw), /floor data this version cannot safely edit/);
  const rectangleArray = structuredClone(drawn);
  rectangleArray.floors.at(-1).sketch.rooms.future = true;
  assert.throws(() => editSketchRoom(structuredClone(rectangleArray), floorId, draw), /valid, unique room rectangles/);
  const target = structuredClone(drawn);
  target.floors.at(-1).sketch.rooms[0].futureWallType = 'unrecognized';
  assert.throws(() => editSketchRoom(structuredClone(target), floorId, { kind: 'remove', roomId }), /valid, unique room rectangles/);
  const roomArray = structuredClone(drawn);
  roomArray.rooms.future = { protected: true };
  assert.throws(() => editSketchRoom(structuredClone(roomArray), floorId, { ...draw, name: 'Renamed' }),
    /room data this version cannot safely edit/);
  const geometryOnly = editSketchRoom(roomArray, floorId, { ...draw, bounds: { ...draw.bounds, y: 120 } });
  assert.equal(geometryOnly.rooms, roomArray.rooms);
  assert.deepEqual(geometryOnly.rooms.future, { protected: true });
  assert.equal(hasUnsupportedWorkspaceData(geometryOnly), true);

  const current = structuredClone(drawn);
  current.floors.at(-1).futureLabel = true;
  current.rooms.at(-1).futureRoom = true;
  current.points.futureData = true;
  const renamed = editSketchRoom(current, floorId, { ...draw, name: 'Renamed' });
  assert.equal(renamed.floors.at(-1).futureLabel, true);
  assert.equal(renamed.rooms.at(-1).futureRoom, true);
  assert.equal(renamed.points, current.points);
  assert.equal(hasUnsupportedWorkspaceData(renamed), true);
  assert.deepEqual(drawn, original);
});


test('sketch controls disambiguate duplicate room names using drawing coordinates and stable ordinal fallback', () => {
  const rooms = [
    { id: 'closet-b', name: 'Closet' }, { id: 'closet-a', name: 'Closet' }, { id: 'closet-c', name: 'Closet' },
    { id: 'closet-d', name: 'Closet' }, { id: 'washroom', name: 'Washroom' }, { id: 'study', name: 'Study' },
  ];
  const sketch = { ...blankSketch(), rooms: [
    sketchRect('closet-a', { x: 100, y: 50 }),
    sketchRect('closet-b', { x: 500, y: 300 }),
    sketchRect('closet-d', { x: 500, y: 300 }),
    sketchRect('study'),
  ] };
  const choices = sketchRoomChoices(rooms, sketch);
  assert.deepEqual(choices.map(({ id, label }) => [id, label]), [
    ['closet-a', 'Closet (left 100, top 50)'],
    ['closet-b', 'Closet (left 500, top 300; room 2)'],
    ['closet-c', 'Closet (not drawn yet; room 3)'],
    ['closet-d', 'Closet (left 500, top 300; room 4)'],
    ['study', 'Study'],
    ['washroom', 'Washroom (not drawn yet)'],
  ]);
  assert.deepEqual(sketchRoomChoices([...rooms].reverse(), { ...sketch, rooms: [...sketch.rooms].reverse() }), choices);
  assert.equal(new Set(choices.map(room => room.label)).size, choices.length);
});


test('sketch choice labels reserve literal names and the new-room action after whitespace normalization', () => {
  const rooms = [
    { id: 'a', name: 'Closet' },
    { id: 'b', name: 'Closet' },
    { id: 'c', name: 'Closet (left 100,   top 60)' },
    { id: 'd', name: 'New room' },
    { id: 'e', name: 'New  room (choice 2)' },
    { id: 'f', name: 'Closet (left 100, top 60) (choice 2)' },
  ];
  const sketch = { ...blankSketch(), rooms: rooms.map((room, index) =>
    sketchRect(room.id, { x: 100 + index * 100, y: 60 })) };
  const choices = sketchRoomChoices(rooms, sketch);
  const label = id => choices.find(room => room.id === id).label;
  assert.equal(label('a'), 'Closet (left 100, top 60) (choice 3)');
  assert.equal(label('b'), 'Closet (left 200, top 60)');
  assert.equal(label('c'), rooms[2].name);
  assert.equal(label('d'), 'New room (choice 3)');
  assert.equal(label('e'), rooms[4].name);
  assert.equal(label('f'), rooms[5].name);
  const rendered = [newSketchRoomLabel, ...choices.map(room => room.label)]
    .map(text => text.trim().replace(/\s+/g, ' ').toLowerCase());
  assert.equal(new Set(rendered).size, rendered.length);
  assert.deepEqual(sketchRoomChoices([...rooms].reverse(), { ...sketch, rooms: [...sketch.rooms].reverse() }), choices);
});


test('each dragged corner moves in drawing units while the opposite corner stays fixed', () => {
  const start = { x: 200, y: 150, width: 300, height: 250 };
  for (const [corner, expected] of [
    ['top-left', { x: 235, y: 130, width: 265, height: 270 }],
    ['top-right', { x: 200, y: 130, width: 335, height: 270 }],
    ['bottom-left', { x: 235, y: 150, width: 265, height: 230 }],
    ['bottom-right', { x: 200, y: 150, width: 335, height: 230 }],
  ]) assert.deepEqual(resizeRoomCorner(start, corner, 35.25, -20.25), expected);
  assert.deepEqual(resizeRoomCorner(start, 'top-left', 0, 0), start);
  assert.deepEqual(resizeRoomCorner(start, 'bottom-right', Infinity, 50), start);
  assert.deepEqual(start, { x: 200, y: 150, width: 300, height: 250 });
});

test('corner drags clamp independently to the artboard and minimum size without crossing', () => {
  const start = { x: 200, y: 150, width: 300, height: 250 };
  for (const [corner, dx, dy, expected] of [
    ['top-left', -2000, -2000, { x: 0, y: 0, width: 500, height: 400 }],
    ['top-right', 2000, -2000, { x: 200, y: 0, width: 800, height: 400 }],
    ['bottom-left', -2000, 2000, { x: 0, y: 150, width: 500, height: 600 }],
    ['bottom-right', 2000, 2000, { x: 200, y: 150, width: 800, height: 600 }],
    ['top-left', 2000, 2000, { x: 460, y: 360, width: 40, height: 40 }],
    ['top-right', -2000, 2000, { x: 200, y: 360, width: 40, height: 40 }],
    ['bottom-left', 2000, -2000, { x: 460, y: 150, width: 40, height: 40 }],
    ['bottom-right', -2000, -2000, { x: 200, y: 150, width: 40, height: 40 }],
  ]) {
    const bounds = resizeRoomCorner(start, corner, dx, dy);
    assert.deepEqual(bounds, expected);
    validateRoomSketch({ ...blankSketch(), rooms: [{ roomId: 'room', ...bounds }] });
  }
});


test('configured panel size exposes every real slot and leaves legacy labels reachable', () => {
  const { directory, linked, contender } = panelRecordsFixture();
  const configured = applyPanelSettings(directory, { roomId: null, slotCount: 5 });
  const layout = panelLayout(configured);
  assert.equal(layout.rows.length, 3);
  assert.deepEqual(layout.rows[2], { kind: 'pair', odd: { position: 5, kind: 'blank' }, even: null });
  assert.ok(layout.fallback.some(item => item.breaker.id === contender.id && item.label === '20' && item.reason === 'outside'));
  assert.ok(layout.fallback.some(item => item.label === '01' && item.reason === 'explicit'));
  assert.equal(configured.breakers, directory.breakers);
  assert.equal(configured.points, directory.points);
  assert.equal(configured.recordedEmptySlots, directory.recordedEmptySlots);
  assert.throws(() => applyPanelSettings(configured, { roomId: null, slotCount: 2 }), /slots 3/);
  assert.throws(() => applyPanelSettings(configured, { roomId: null, slotCount: 85 }), /whole number/);
  const sized = applyPanelSettings(configured, { roomId: null, slotCount: 84 });
  assert.equal(panelLayout(sized).rows.length, 42);
  const moved = previewPanelEdit(sized, { kind: 'breaker', breakerId: linked.id, slots: [80, 82] }).next;
  const marked = previewPanelEdit(moved, { kind: 'empty', slot: 84, marked: true }).next;
  assert.throws(() => applyPanelSettings(marked, { roomId: null, slotCount: 82 }), /slots 84/);
  assert.throws(() => applyPanelSettings(marked, { roomId: null, slotCount: null }), /slots 80, 82, 84/);
  assert.throws(() => previewPanelEdit(configured, { kind: 'empty', slot: 6, marked: true }), /1 to 5/);
});

test('main panel location uses a room ID, retains it on rename, and refuses orphaning', () => {
  let directory = applyEdit(emptyDirectory(), { type: 'floor', name: 'Upstairs' });
  const upstairs = directory.floors[1].id;
  const first = { id: 'fixture-room-one', name: 'Closet', floorId: 'ground' };
  const second = { id: 'fixture-room-two', name: 'Closet', floorId: 'ground' };
  const third = { id: 'fixture-room-three', name: 'Closet', floorId: upstairs };
  directory = { ...directory, rooms: [second, third, first] };
  const options = panelRoomChoices(directory);
  assert.deepEqual(options, [
    { id: first.id, label: 'Closet · Ground floor (room 1)' },
    { id: second.id, label: 'Closet · Ground floor (room 2)' },
    { id: third.id, label: 'Closet · Upstairs' },
  ]);
  assert.deepEqual(panelRoomChoices({ ...directory, rooms: [...directory.rooms].reverse() }), options);
  const configured = applyPanelSettings(directory, { roomId: second.id, slotCount: null });
  assert.notEqual(configured.revision, directory.revision);
  const renamed = applyEdit(configured, { type: 'room', id: second.id, floorId: 'ground', name: 'Renamed closet' });
  assert.equal(renamed.panelSettings.roomId, second.id);
  assert.throws(() => validate({ ...configured, rooms: [first, third] }), /Unassign the panel/);
  assert.throws(() => applyPanelSettings(directory, { roomId: 'missing', slotCount: 10 }), /existing room/);
  const unassigned = applyPanelSettings(configured, { roomId: null, slotCount: null });
  assert.equal(Object.hasOwn(unassigned, 'panelSettings'), false);
  validate({ ...unassigned, rooms: [first, third] });
});

test('full backup round-trips main panel settings and prevents loss on older or directory-only restore', async () => {
  const base = applyEdit(emptyDirectory(), { type: 'room', floorId: 'ground', name: 'Fixture closet' });
  const sized = applyPanelSettings(base, { roomId: base.rooms[0].id, slotCount: 68 });
  const reserved = previewPanelEdit(sized, { kind: 'empty', slot: 65, marked: true }).next;
  const current = JSON.parse(await exportWorkspace(reserved));
  assert.equal(current.version, 7);
  const restored = replacementFromWorkspace(emptyDirectory(), await decodePortableBackup(JSON.stringify(current), fixtureImageDecoder));
  assert.deepEqual(restored.panelSettings, reserved.panelSettings);
  assert.deepEqual(restored.recordedEmptySlots, [65]);
  assert.equal(restored.rooms[0].id, base.rooms[0].id);
  const v4 = await decodePortableBackup(JSON.stringify({ ...current, version: 4 }), fixtureImageDecoder);
  assert.deepEqual(replacementFromWorkspace(restored, v4).panelSettings, reserved.panelSettings);
  const previous = JSON.parse(await exportWorkspace(base));
  for (const version of [1, 2, 3]) {
    const backup = await decodePortableBackup(JSON.stringify({ ...previous, version }), fixtureImageDecoder);
    assert.deepEqual(replacementFromWorkspace(emptyDirectory(), backup).rooms, base.rooms);
    assert.throws(() => replacementFromWorkspace(restored, backup), /older workspace backup cannot replace main panel settings/);
    await assert.rejects(() => decodePortableBackup(JSON.stringify({ ...current, version }), fixtureImageDecoder),
      /Invalid workspace backup records/);
  }
  assert.equal(exportBackup(restored).partial, true);
  assert.doesNotMatch(exportBackup(restored).text, /panelSettings/);
  assert.throws(() => replacementFromBackup(restored, decodeBackup(exportBackup(base).text)), /cannot replace/);
  const unsupported = structuredClone(restored);
  unsupported.panelSettings.future = { value: 1 };
  assert.equal(hasUnsupportedWorkspaceData(unsupported), true);
  assert.throws(() => applyPanelSettings(unsupported, { roomId: null, slotCount: 68 }), /cannot safely edit/);
  await assert.rejects(() => exportWorkspace(unsupported), /Invalid main panel settings/);
});

test('the panel pin follows its assigned room and is never lost silently', async () => {
  const add = (data, name, floorId = 'ground') => applyEdit(data, { type: 'room', floorId, name });
  const rooms = add(add(emptyDirectory(), 'Utility'), 'Garage');
  const [utility, garage] = rooms.rooms;
  assert.throws(() => setPanelPlacement(rooms, { x: .5, y: .5 }), /Assign the main panel/);
  const assigned = applyPanelSettings(rooms, { roomId: utility.id, slotCount: 20 });
  assert.throws(() => setPanelPlacement(assigned, { x: .5, y: .5 }), /floor that has a plan/);
  const sketched = setBlankSketch(assigned, 'ground', true);
  assert.throws(() => setPanelPlacement(sketched, { x: 1.1, y: .5 }), /valid panel location/);
  assert.throws(() => setPanelPlacement(sketched, null), /not on the map/);
  const placed = setPanelPlacement(sketched, { x: .25, y: .75 });
  assert.notEqual(placed.revision, sketched.revision);
  assert.deepEqual(placed.panelSettings, { roomId: utility.id, slotCount: 20, placement: { x: .25, y: .75 } });
  assert.deepEqual(setPanelPlacement(placed, null).panelSettings, assigned.panelSettings);
  assert.throws(() => setBlankSketch(placed, 'ground', false), /without rooms or pins/);

  // Changing only the slot count keeps the pin; changing the room clears it.
  assert.deepEqual(applyPanelSettings(placed, { roomId: utility.id, slotCount: null }).panelSettings,
    { roomId: utility.id, slotCount: null, placement: { x: .25, y: .75 } });
  assert.deepEqual(applyPanelSettings(placed, { roomId: garage.id, slotCount: 20 }).panelSettings,
    { roomId: garage.id, slotCount: 20 });
  for (const panelSettings of [
    { roomId: null, slotCount: 20, placement: { x: .5, y: .5 } },
    { roomId: utility.id, slotCount: 20, placement: { x: 2, y: .5 } },
    { roomId: utility.id, slotCount: 20, placement: { x: .5, y: .5, z: 1 } },
    { roomId: utility.id, slotCount: 20, placement: undefined },
  ]) assert.throws(() => validate({ ...placed, panelSettings }), /Invalid main panel settings/);
  assert.throws(() => validate({ ...placed, floors: assigned.floors }), /panel pin must be within/);

  const text = await exportWorkspace(placed);
  const restored = replacementFromWorkspace(placed, await decodePortableBackup(text, fixtureImageDecoder));
  assert.deepEqual(restored.panelSettings, placed.panelSettings);
  await assert.rejects(() => decodePortableBackup(JSON.stringify({ ...JSON.parse(text), version: 4 }), fixtureImageDecoder),
    /Invalid workspace backup records/);
  const v4 = await decodePortableBackup(
    JSON.stringify({ ...JSON.parse(await exportWorkspace(sketched)), version: 4 }), fixtureImageDecoder);
  assert.deepEqual(replacementFromWorkspace(sketched, v4).panelSettings, sketched.panelSettings);
  assert.throws(() => replacementFromWorkspace(placed, v4), /cannot replace the panel pin/);
  const v5 = await decodePortableBackup(JSON.stringify({ ...JSON.parse(text), version: 5 }), fixtureImageDecoder);
  assert.deepEqual(replacementFromWorkspace(placed, v5).panelSettings, placed.panelSettings);
});

test('replacing or removing a floor-plan image handles the panel pin on that floor only', async () => {
  const data = await backupFixture();
  const floor = data.floors.find(item => item.plan);
  const withRoom = applyEdit(data, { type: 'room', floorId: floor.id, name: 'Panel closet' });
  const roomId = withRoom.rooms.at(-1).id;
  const placed = setPanelPlacement(applyPanelSettings(withRoom, { roomId, slotCount: null }), { x: .1, y: .2 });
  const cleared = { roomId, slotCount: null };
  assert.equal(previewRemoveFloorPlan(placed, floor.id).panelPlaced, true);
  assert.deepEqual(removeFloorPlan(placed, floor.id).panelSettings, cleared);
  assert.deepEqual(setFloorPlan(placed, floor.id, floor.plan, 'clear').panelSettings, cleared);
  assert.deepEqual(setFloorPlan(placed, floor.id, floor.plan, 'keep').panelSettings, placed.panelSettings);
  const other = applyEdit(placed, { type: 'floor', name: 'Attic' });
  const attic = setFloorPlan(other, other.floors.at(-1).id, floor.plan, null);
  assert.equal(previewRemoveFloorPlan(attic, other.floors.at(-1).id).panelPlaced, false);
  assert.deepEqual(removeFloorPlan(attic, other.floors.at(-1).id).panelSettings, placed.panelSettings);
});


test('deleting a non-switch device cleans incoming switch links and fails closed on unknown fields', () => {
  const { directory, low, high, north, south } = switchFixture();
  let mapped = setSwitchControls(directory, north.id, { role: '3-way', style: null, targets: [low.id, high.id] });
  mapped = setSwitchControls(mapped, south.id, { role: null, style: null, targets: [high.id] });
  const snapshot = structuredClone(mapped);
  const preview = previewDeleteDevice(mapped, high.id);
  assert.equal(preview.point.id, high.id);
  assert.deepEqual(preview.controlledBy.map(item => item.id), [north.id, south.id]);
  assert.deepEqual(mapped, snapshot);
  assert.throws(() => previewDeleteDevice(mapped, north.id), /switch deletion/);
  assert.throws(() => deleteDevice(mapped, 'missing'), /not found/);

  const deleted = deleteDevice(mapped, high.id);
  assert.notEqual(deleted.revision, mapped.revision);
  assert.equal(deleted.points.some(item => item.id === high.id), false);
  assert.deepEqual(deleted.points.find(item => item.id === north.id).switchDetails,
    { role: '3-way', style: null, targets: [low.id] });
  assert.equal(Object.hasOwn(deleted.points.find(item => item.id === south.id), 'switchDetails'), false);
  assert.deepEqual(deleted.breakers, mapped.breakers);

  const foreignPoints = structuredClone(mapped);
  foreignPoints.points.future = true;
  assert.throws(() => deleteDevice(structuredClone(foreignPoints), high.id), /device data this version cannot safely edit/);

  const foreignSwitch = structuredClone(mapped);
  foreignSwitch.points.find(item => item.id === north.id).switchDetails.future = true;
  assert.throws(() => deleteDevice(structuredClone(foreignSwitch), high.id), /switch data this version cannot safely edit/);
  // Unrelated switch with unknown switchDetails is preserved when deleting a device it does not control.
  const unaffected = deleteDevice(structuredClone(foreignSwitch), directory.points.find(item => item.name === 'Unknown fixture').id);
  assert.equal(unaffected.points.find(item => item.id === north.id).switchDetails.future, true);
});

test('deleting a room unassigns devices, clears its sketch rectangle, and guards the main panel room', async () => {
  const { directory, floorId, roomId, pointId } = await mixedSketchFixture();
  let sketched = setBlankSketch(directory, floorId, true);
  sketched = editSketchRoom(sketched, floorId, {
    kind: 'draw', create: false, roomId, name: 'Workshop', bounds: { x: 100, y: 100, width: 200, height: 150 },
  });
  sketched = setPlacement(sketched, pointId, { x: 0.4, y: 0.4 });
  const assignedPanel = applyPanelSettings(sketched, { roomId, slotCount: 20 });

  const blocked = previewDeleteRoom(assignedPanel, roomId);
  assert.equal(blocked.blocksPanel, true);
  assert.equal(blocked.hasSketchRect, true);
  assert.deepEqual(blocked.points.map(item => item.id), [pointId]);
  assert.throws(() => deleteRoom(assignedPanel, roomId), /main panel is assigned/);

  const unassignedPanel = applyPanelSettings(assignedPanel, { roomId: null, slotCount: 20 });
  const deleted = deleteRoom(unassignedPanel, roomId);
  assert.notEqual(deleted.revision, unassignedPanel.revision);
  assert.equal(deleted.rooms.some(room => room.id === roomId), false);
  const keptDevice = deleted.points.find(item => item.id === pointId);
  assert.equal(keptDevice.roomId, null);
  assert.equal(keptDevice.floorId, floorId);
  assert.deepEqual(keptDevice.placement, { x: 0.4, y: 0.4 });
  assert.deepEqual(deleted.floors.find(floor => floor.id === floorId).sketch.rooms, []);
  assert.deepEqual(deleted.panelSettings, { roomId: null, slotCount: 20 });

  const foreignRooms = structuredClone(unassignedPanel);
  foreignRooms.rooms.future = true;
  assert.throws(() => deleteRoom(structuredClone(foreignRooms), roomId), /room data this version cannot safely edit/);
});

test('deleting a floor keeps at least one floor, guards the panel room, and cleans cross-floor switch links', async () => {
  const { directory, floorId, roomId, pointId } = await mixedSketchFixture();
  let data = setBlankSketch(directory, floorId, true);
  const groundSwitch = data.points.find(item => item.kind === 'Switch' && item.floorId === 'ground');
  data = setSwitchControls(data, groundSwitch.id, { role: null, style: null, targets: [pointId] });
  const withPanel = applyPanelSettings(data, { roomId, slotCount: null });

  assert.equal(previewDeleteFloor(emptyDirectory(), 'ground').onlyFloor, true);
  assert.throws(() => deleteFloor(emptyDirectory(), 'ground'), /at least one floor/);
  assert.equal(previewDeleteFloor(withPanel, floorId).panelRoom.id, roomId);
  assert.throws(() => deleteFloor(withPanel, floorId), /main panel is assigned/);

  const preview = previewDeleteFloor(data, floorId);
  assert.equal(preview.hasSketch, true);
  assert.deepEqual(preview.rooms.map(room => room.id), [roomId]);
  assert.deepEqual(preview.points.map(item => item.id), [pointId]);
  assert.deepEqual(preview.affectedSwitches.map(item => item.id), [groundSwitch.id]);

  const deleted = deleteFloor(data, floorId);
  assert.equal(deleted.floors.some(floor => floor.id === floorId), false);
  assert.equal(deleted.rooms.some(room => room.floorId === floorId), false);
  assert.equal(deleted.points.some(item => item.floorId === floorId), false);
  assert.equal(Object.hasOwn(deleted.points.find(item => item.id === groundSwitch.id), 'switchDetails'), false);
  assert.deepEqual(deleted.breakers, data.breakers);

  const foreignPlan = structuredClone(data);
  foreignPlan.floors[0].plan.future = true;
  assert.throws(() => deleteFloor(structuredClone(foreignPlan), 'ground'), /floor-plan data this version cannot safely edit/);
});

test('deleting a device, switch, room or floor refuses to discard unknown fields on any removed record', async () => {
  const { directory, floorId, roomId, pointId } = await mixedSketchFixture();
  const switchId = directory.points.find(item => item.kind === 'Switch' && item.floorId === 'ground').id;
  let base = applyEdit(directory, { type: 'floor', id: floorId, name: 'Sketch floor', level: 1 });
  base = setPlacement(setBlankSketch(base, floorId, true), pointId, { x: 0.4, y: 0.4 });
  base.points.find(item => item.id === pointId).assignment =
    { breakerId: base.breakers[0].id, confidence: 'inferred', evidence: null };
  const device = data => data.points.find(item => item.id === pointId);
  const control = data => data.points.find(item => item.id === switchId);
  const place = data => data.rooms.find(item => item.id === roomId);
  const removals = {
    device: data => deleteDevice(data, pointId), switch: data => deleteSwitch(data, switchId),
    room: data => deleteRoom(data, roomId), floor: data => deleteFloor(data, floorId),
  };
  // Every supported optional field, including level, sketch and pin, still allows deletion.
  for (const remove of Object.values(removals)) remove(structuredClone(base));

  for (const [target, refused] of [
    [device, ['device', 'floor']],
    [data => device(data).assignment, ['device', 'floor']],
    [data => device(data).placement, ['device', 'floor']],
    [control, ['switch']],
    [place, ['room', 'floor']],
    [data => data.floors.find(item => item.id === floorId), ['floor']],
  ]) {
    const data = structuredClone(base);
    target(data).future = { keep: true };
    const before = structuredClone(data);
    for (const [name, remove] of Object.entries(removals)) {
      if (refused.includes(name)) assert.throws(() => remove(data), /cannot safely delete .*Open a version/, name);
      // Records that survive the deletion keep their unknown fields.
      else assert.deepEqual(target(remove(data)).future, { keep: true }, name);
      assert.deepEqual(data, before);
    }
  }
});

test('clearing a pin and removing a floor-plan image keep directory records and fail closed on unknown fields', async () => {
  const { directory, floorId, pointId } = await mixedSketchFixture();
  const sketched = setPlacement(setBlankSketch(directory, floorId, true), pointId, { x: 0.45, y: 0.65 });
  assert.throws(() => setBlankSketch(sketched, floorId, false), /without rooms or pins/);
  const unplaced = clearPlacement(sketched, pointId);
  assert.equal(Object.hasOwn(unplaced.points.find(item => item.id === pointId), 'placement'), false);
  assert.deepEqual(unplaced.points.find(item => item.id === pointId).assignment,
    sketched.points.find(item => item.id === pointId).assignment);
  assert.equal(setBlankSketch(unplaced, floorId, false).floors.find(floor => floor.id === floorId).sketch, undefined);
  assert.throws(() => clearPlacement(unplaced, pointId), /placed device/);

  const foreignPin = structuredClone(sketched);
  foreignPin.points.find(item => item.id === pointId).placement.future = 1;
  assert.throws(() => clearPlacement(structuredClone(foreignPin), pointId), /pin data this version cannot safely edit/);

  const groundPlaced = unplaced.points.filter(item => item.floorId === 'ground' && item.placement);
  assert.equal(previewRemoveFloorPlan(unplaced, 'ground').placedPoints.length, groundPlaced.length);
  const removedPlan = removeFloorPlan(unplaced, 'ground');
  assert.equal(Object.hasOwn(removedPlan.floors.find(floor => floor.id === 'ground'), 'plan'), false);
  assert.equal(removedPlan.points.filter(item => item.floorId === 'ground' && item.placement).length, 0);
  assert.equal(removedPlan.points.length, unplaced.points.length);
  assert.ok(removedPlan.floors.find(floor => floor.id !== 'ground' && floor.id !== floorId).plan);
  assert.throws(() => removeFloorPlan(removedPlan, 'ground'), /floor-plan image/);

  const foreignPlan = structuredClone(unplaced);
  foreignPlan.floors[0].plan.future = true;
  assert.throws(() => removeFloorPlan(structuredClone(foreignPlan), 'ground'), /floor-plan data this version cannot safely edit/);
});

test('breaker position ordering sorts naturally across numeric and literal labels', () => {
  const unsorted = [
    layoutFixture('Upper', ['12']),
    layoutFixture('Custom', ['A-1']),
    layoutFixture('Kitchen', ['2', '4']),
    layoutFixture('Hall', ['10']),
    layoutFixture('Alpha', ['1']),
  ];
  assert.deepEqual([...unsorted].sort(byBreakerPosition).map(item => breakerName(item)), [
    '1 · Alpha',
    '2, 4 · Kitchen',
    '10 · Hall',
    '12 · Upper',
    'A-1 · Custom',
  ]);
});

test('only complete exports of the persisted revision update backup recency', () => {
  assert.deepEqual(backupFreshness(null, null, false), { stale: false, record: true });
  assert.deepEqual(backupFreshness('a', 'a', false), { stale: false, record: true });
  assert.deepEqual(backupFreshness('a', 'a', true), { stale: false, record: false });
  for (const [view, persisted] of [[null, 'first'], ['a', 'b'], ['a', null], [null, 'reset']]) {
    assert.deepEqual(backupFreshness(view, persisted, false), { stale: true, record: false });
    assert.deepEqual(backupFreshness(view, persisted, true), { stale: true, record: false });
  }
});

test('backup recency uses the local date and compares revisions', () => {
  const date = localDate(new Date(2026, 0, 5, 23, 59));
  assert.equal(date, '2026-01-05');
  assert.equal(localDate(new Date(2026, 0, 6, 0, 0)), '2026-01-06');
  assert.equal(backupFilename('breaker-guru-workspace', date), 'breaker-guru-workspace-2026-01-05.json');

  const last = parseLastBackup(JSON.stringify({ revision: 'a', date }));
  assert.deepEqual(last, { revision: 'a', date });
  for (const bad of [null, '', '{', '1', '{"revision":1,"date":"2026-01-05"}', '{"revision":"a","date":"soon"}']) {
    assert.equal(parseLastBackup(bad), null);
  }
  assert.match(describeRecency(null, 'a', false), /No complete backup/);
  assert.match(describeRecency(last, 'a', false), /2026-01-05.*No changes since/);
  assert.match(describeRecency(last, 'b', false), /2026-01-05.*has changed since/);
  assert.match(describeRecency(last, 'a', true), /older data/);
});

test('stale tracking ignores revisions the tab already holds', () => {
  const tab = staleTracker();
  tab.notice('b');
  assert.equal(tab.isStale(), false, 'nothing is loaded yet');
  tab.hold('b');
  assert.equal(tab.isStale(), false, 'the load already included the noticed write');
  tab.hold('c');
  tab.notice('b');
  assert.equal(tab.isStale(), false, 'a late notice is not newer');
  tab.notice('d');
  assert.equal(tab.isStale(), true);
});

test('slot proposals follow labels and existing pairs without claiming taken slots', () => {
  const breaker = (id, positions, physicalSlots) =>
    ({ id, panelId: 'main', name: id, positions, panelLabel: null, amps: null, poles: null, ...(physicalSlots ? { physicalSlots } : {}) });
  const panel = (breakers, extra = {}) => ({ breakers, panelSettings: { roomId: null, slotCount: 12 }, ...extra });
  const propose = (item, slot, others = [], extra = {}) => proposedSlots(panel([item, ...others], extra), item, slot);
  assert.deepEqual(propose(breaker('a', ['4', '2']), 4), [2, 4]);
  assert.deepEqual(propose(breaker('a', ['02', '04']), 2), [2, 4]);
  // Labels that name other slots, are not adjacent, or are not numbers propose only the chosen slot.
  assert.deepEqual(propose(breaker('a', ['2', '4']), 7), [7]);
  assert.deepEqual(propose(breaker('a', ['2', '3']), 2), [2]);
  assert.deepEqual(propose(breaker('a', ['2', 'A']), 2), [2]);
  // A partner slot that is recorded for another breaker or marked empty is left alone.
  assert.deepEqual(propose(breaker('a', ['2', '4']), 2, [breaker('b', ['B'], [4])]), [2]);
  assert.deepEqual(propose(breaker('a', ['2', '4']), 2, [], { recordedEmptySlots: [4] }), [2]);
  // A recorded pair stays a pair when moved, preferring the chosen slot as the upper one.
  assert.deepEqual(propose(breaker('a', ['A'], [1, 3]), 8), [8, 10]);
  assert.deepEqual(propose(breaker('a', ['A'], [1, 3]), 11), [9, 11]);
  assert.deepEqual(propose(breaker('a', ['A'], [1, 3]), 11, [], { recordedEmptySlots: [9] }), [11]);

  assert.equal(labelsMatchSlots(breaker('a', ['4', '02'], [2, 4])), true);
  assert.equal(labelsMatchSlots(breaker('a', ['2', '4'], [1, 3])), false);
  assert.equal(labelsMatchSlots(breaker('a', ['A'], [1])), false);

  // Recording some of a breaker's slots names the ones that stop showing it.
  assert.deepEqual(vacatedSlots(panel([breaker('a', ['2', '4', '6'])]), 'a', [2]), [4, 6]);
  assert.deepEqual(vacatedSlots(panel([breaker('a', ['A'], [1, 3])]), 'a', [8, 10]), [1, 3]);
  assert.deepEqual(vacatedSlots(panel([breaker('a', ['2', '4'])]), 'a', [2, 4]), []);
  assert.deepEqual(vacatedSlots(panel([breaker('a', ['2', '4']), breaker('b', ['4'])]), 'a', [2]), [4]);
  assert.deepEqual(vacatedSlots(panel([breaker('a', ['5'], [1, 3]), breaker('b', ['5']), breaker('c', ['5'])]), 'a', [7]), [1, 3]);
});

test('dragging a room snaps moved edges only and stays on the artboard', () => {
  const room = { x: 110, y: 130, width: 301, height: 200 };
  assert.deepEqual(moveRoom(room, 33, -10), { ...room, x: 143, y: 120 });
  assert.deepEqual(moveRoom(room, 33, -20, true), { ...room, x: 150, y: 100 });
  // Slight drift on the other axis keeps its exact value.
  assert.deepEqual(moveRoom(room, 33, 4, true), { ...room, x: 150 });
  assert.deepEqual(moveRoom(room, 0, 0, true), room);
  assert.deepEqual(moveRoom(room, 5000, 5000, true), { ...room, x: 699, y: 550 });
  assert.deepEqual(moveRoom(room, -5000, -5000, true), { ...room, x: 0, y: 0 });
  assert.deepEqual(moveRoom(room, NaN, 1, true), room);

  assert.deepEqual(resizeRoomCorner(room, 'bottom-right', 20, -4, true), { ...room, width: 315 });
  assert.deepEqual(resizeRoomCorner(room, 'top-left', 0, 0, true), room);
  assert.deepEqual(resizeRoomCorner(room, 'bottom-right', 5000, -5000, true), { ...room, width: 890, height: 40 });
});

const feet = (count, inches = 0) => (count * 12 + inches) * 25_400;

test('room lengths read common feet, inch and metric entries exactly', () => {
  for (const [text, unit, expected] of [
    ['12 ft 6 in', 'ft', feet(12, 6)], ['12\' 6"', 'ft', feet(12, 6)], ['12\u2032 6 1/2\u2033', 'ft', feet(12, 6.5)],
    ["12'6", 'ft', feet(12, 6)], ['12.5', 'ft', feet(12, 6)], ['30 in', 'ft', feet(2, 6)], ['3.8 m', 'ft', 3_800_000],
    ['3,8', 'm', 3_800_000], ['380 cm', 'm', 3_800_000], ['12 ft', 'm', feet(12)], ['0', 'ft', 0],
  ]) assert.equal(parseLength(text, unit), expected, text);
  for (const text of ['', 'wide', '-4', '12 6', '12 ft 13 in', '1/0 in', '201 m', '12 ft 6 m', '1e3']) {
    assert.equal(parseLength(text, 'ft'), null, text);
  }
  assert.equal(formatLength(feet(12, 6.5), 'ft'), '12 ft 6.5 in');
  assert.equal(formatLength(feet(12), 'ft'), '12 ft');
  assert.equal(formatLength(feet(12) - 1, 'ft'), '12 ft', 'Rounding never shows 12 inches.');
  assert.equal(formatLength(feet(0, 9), 'ft'), '9 in');
  assert.equal(formatLength(3_810_000, 'm'), '3.81 m');
  for (let eighths = 1; eighths < 2000; eighths++) {
    const length = eighths * 3175;
    assert.equal(parseLength(formatLength(length, 'ft'), 'ft'), length);
  }
});

async function scaledFixture() {
  const { directory, floorId, roomId, pointId } = await mixedSketchFixture();
  let drawn = setPlacement(setBlankSketch(directory, floorId, true), pointId, { x: 0.4, y: 0.6 });
  drawn = editSketchRoom(drawn, floorId, { kind: 'draw', roomId, create: false, name: 'Den',
    bounds: { x: 100, y: 100, width: 300, height: 200 } });
  drawn = editSketchRoom(drawn, floorId, { kind: 'draw', roomId: 'next-door', create: true, name: 'Next door',
    bounds: { x: 400, y: 100, width: 201, height: 200 } });
  const sketchOf = data => data.floors.find(floor => floor.id === floorId).sketch;
  return { drawn, floorId, roomId, pointId, sketchOf };
}

test('a floor scale estimates drawn rooms without moving anything, and entered dimensions stay exact', async () => {
  const { drawn, floorId, roomId, sketchOf } = await scaledFixture();
  const width = scaleWidthFor(sketchOf(drawn), feet(25, 0.6));
  assert.equal(width, feet(50), 'The drawn rooms span 501 of 1000 units.');
  const scale = { unit: 'ft', width };
  const scaled = setSketchScale(drawn, floorId, scale);
  assert.notEqual(scaled.revision, drawn.revision);
  assert.equal(scaled.points, drawn.points);
  assert.deepEqual(sketchOf(scaled), { ...sketchOf(drawn), scale });
  assert.equal(describeRoomSize(sketchOf(scaled).rooms[0], scale), 'about 15 ft × about 10 ft');

  const size = { width: feet(12, 6.5), length: null };
  const bounds = { x: 100, y: 100, width: toUnits(size.width, scale), height: 200 };
  const sized = editSketchRoom(scaled, floorId, { kind: 'draw', roomId, create: false, name: 'Den', bounds, size });
  assert.deepEqual(sketchOf(sized).rooms[0], { roomId, ...bounds, size });
  assert.equal(describeRoomSize(sketchOf(sized).rooms[0], scale), '12 ft 6.5 in × about 10 ft');
  assert.throws(() => editSketchRoom(scaled, floorId, { kind: 'draw', roomId, create: false, name: 'Den',
    bounds: { ...bounds, width: 300 }, size }), /must match the sketch scale/);
  assert.throws(() => editSketchRoom(drawn, floorId, { kind: 'draw', roomId, create: false, name: 'Den', bounds, size }),
    /must match the sketch scale/);
  assert.deepEqual(sketchOf(setSketchScale(sized, floorId, { ...scale, unit: 'm' })).rooms, sketchOf(sized).rooms);

  const removed = sketchOf(setSketchScale(sized, floorId, null));
  assert.deepEqual(removed, { width: 1000, height: 750, rooms: [{ roomId, ...bounds }, sketchOf(drawn).rooms[1]] });
  assert.throws(() => setSketchScale(drawn, floorId, { unit: 'ft', width: feet(2) }), /from 1 m to 200 m/);
  assert.throws(() => setSketchScale(drawn, 'ground', scale), /floor with a room sketch/);
});

test('zooming a floor keeps real sizes, touching rooms and pin locations together', async () => {
  const { drawn, floorId, roomId, pointId, sketchOf } = await scaledFixture();
  const scale = { unit: 'ft', width: feet(50) };
  const size = { width: feet(15), length: feet(10) };
  const sized = editSketchRoom(setSketchScale(drawn, floorId, scale), floorId, {
    kind: 'draw', roomId, create: false, name: 'Den', bounds: { x: 100, y: 100, width: 300, height: 200 }, size,
  });
  const before = structuredClone(sized);
  const zoomed = setSketchScale(sized, floorId, { unit: 'ft', width: feet(75) });
  assert.deepEqual(sized, before);
  const [den, next] = sketchOf(zoomed).rooms;
  assert.deepEqual(den, { roomId, x: 67, y: 67, width: 200, height: 133, size });
  assert.equal(next.x, den.x + den.width, 'Rooms that touched still touch.');
  const placement = zoomed.points.find(point => point.id === pointId).placement;
  assert.ok(Math.abs(placement.x - 0.4 / 1.5) < 1e-12 && Math.abs(placement.y - 0.4) < 1e-12);
  assert.equal(zoomed.floors[0], sized.floors[0]);
  assert.deepEqual(zoomed.points.filter(point => point.id !== pointId), sized.points.filter(point => point.id !== pointId));

  assert.throws(() => setSketchScale(sized, floorId, { unit: 'ft', width: feet(28) }), /would not fit|would fall outside/);
  const small = editSketchRoom(sized, floorId, { kind: 'draw', roomId, create: false, name: 'Den',
    bounds: { x: 0, y: 0, width: 40, height: 40 }, size: { width: feet(2), length: feet(2) } });
  assert.throws(() => setSketchScale(small, floorId, { unit: 'ft', width: feet(300) }), /Den would be too small/);
  const foreign = structuredClone(sized);
  foreign.points.find(point => point.id === pointId).placement.future = true;
  assert.throws(() => zoomSketch(foreign, floorId, feet(75)), /pin data this version cannot safely edit/);

  // A room too large for the drawing zooms the floor out in the same save.
  assert.equal(widthToFit(feet(65), feet(20), 'ft'), feet(65));
  assert.equal(widthToFit(feet(10), feet(40), 'ft'), feet(55));
  assert.equal(widthToFit(feet(700), 1, 'ft'), null);
  const wide = { width: feet(60), length: feet(10) };
  const zoomTo = feet(65);
  const drawnWide = { ...scale, width: zoomTo };
  const added = editSketchRoom(sized, floorId, { kind: 'draw', roomId: 'hall', create: true, name: 'Hall', size: wide, zoomTo,
    bounds: { x: 77, y: 400, width: toUnits(wide.width, drawnWide), height: toUnits(wide.length, drawnWide) } });
  assert.equal(sketchOf(added).scale.width, zoomTo);
  assert.deepEqual(sketchOf(added).rooms.map(room => room.size), [size, undefined, wide]);
});

test('zooming a floor moves the panel pin on that floor only', async () => {
  const { drawn, floorId, roomId } = await scaledFixture();
  const scaled = setSketchScale(drawn, floorId, { unit: 'ft', width: feet(50) });
  const placed = setPanelPlacement(applyPanelSettings(scaled, { roomId, slotCount: 20 }), { x: 0.6, y: 0.3 });
  const zoomed = setSketchScale(placed, floorId, { unit: 'ft', width: feet(75) });
  const { placement, ...settings } = zoomed.panelSettings;
  assert.deepEqual(settings, { roomId, slotCount: 20 });
  assert.ok(Math.abs(placement.x - 0.4) < 1e-12 && Math.abs(placement.y - 0.2) < 1e-12);
  assert.deepEqual(setSketchScale(placed, floorId, null).panelSettings, placed.panelSettings, 'Removing a scale moves nothing.');

  const edge = setPanelPlacement(placed, { x: 0.95, y: 0.3 });
  assert.throws(() => setSketchScale(edge, floorId, { unit: 'ft', width: feet(45) }), /main panel pin would fall outside/);

  const withOther = applyEdit(scaled, { type: 'room', floorId: 'ground', name: 'Utility' });
  const elsewhere = setPanelPlacement(
    applyPanelSettings(withOther, { roomId: withOther.rooms.at(-1).id, slotCount: 20 }), { x: 0.95, y: 0.95 });
  assert.equal(setSketchScale(elsewhere, floorId, { unit: 'ft', width: feet(75) }).panelSettings, elsewhere.panelSettings);
});

test('dragging a corner of a scaled room records tidy dimensions and keeps the opposite corner', () => {
  const scale = { unit: 'ft', width: feet(50) };
  const start = { x: 200, y: 150, width: 300, height: 250 };
  const size = { width: feet(15), length: null };
  for (const corner of ['top-left', 'top-right', 'bottom-left', 'bottom-right']) {
    for (const [dx, dy] of [[37, -21], [-64, 80], [3000, 3000], [-3000, -3000]]) {
      for (const snap of [false, true]) {
        const next = resizeScaledRoom(start, size, corner, dx, dy, snap, scale);
        const right = value => value.x + value.width;
        const bottom = value => value.y + value.height;
        assert.equal(corner.endsWith('left') ? right(next.bounds) : next.bounds.x, corner.endsWith('left') ? right(start) : start.x);
        assert.equal(corner.startsWith('top') ? bottom(next.bounds) : next.bounds.y, corner.startsWith('top') ? bottom(start) : start.y);
        validateRoomSketch({ ...blankSketch(), scale, rooms: [{ roomId: 'r', ...next.bounds, size: next.size }] });
      }
    }
  }
  const across = resizeScaledRoom(start, size, 'bottom-right', 37, 0, false, scale);
  assert.deepEqual(across.size, { width: feet(16, 10), length: null }, 'Only the dragged side is recorded.');
  assert.deepEqual(resizeScaledRoom(start, null, 'bottom-right', 0, 0, false, scale), { bounds: start, size: null });
});

test('full backups transfer scaled sketches, and older ones cannot carry or erase a scale', async () => {
  const { drawn, floorId, roomId, sketchOf } = await scaledFixture();
  const scale = { unit: 'm', width: 20_000_000 };
  const scaled = editSketchRoom(setSketchScale(drawn, floorId, scale), floorId, { kind: 'draw', roomId, create: false, name: 'Den',
    bounds: { x: 100, y: 100, width: 190, height: 200 }, size: { width: 3_800_000, length: null } });
  const wire = JSON.parse(await exportWorkspace(scaled));
  const decoded = await decodePortableBackup(JSON.stringify(wire), fixtureImageDecoder);
  assert.deepEqual(sketchOf(replacementFromWorkspace(emptyDirectory(), decoded)), sketchOf(scaled));
  await assert.rejects(() => decodePortableBackup(JSON.stringify({ ...wire, version: 5 }), fixtureImageDecoder), /Invalid room sketch/);
  const unscaled = JSON.parse(await exportWorkspace(drawn));
  const old = await decodePortableBackup(JSON.stringify({ ...unscaled, version: 5 }), fixtureImageDecoder);
  // Version 6 introduced scales, so those files stay restorable.
  const v6 = await decodePortableBackup(JSON.stringify({ ...wire, version: 6 }), fixtureImageDecoder);
  assert.deepEqual(sketchOf(replacementFromWorkspace(scaled, v6)), sketchOf(scaled));
  assert.deepEqual(sketchOf(replacementFromWorkspace(drawn, old)), sketchOf(drawn));
  assert.throws(() => replacementFromWorkspace(scaled, old), /older workspace backup cannot replace room sketch scales/);
  for (const change of [{ scale: { ...scale, future: 1 } }, { scale: { ...scale, unit: 'yd' } }, { scale: { ...scale, width: 1.5 } }]) {
    assert.throws(() => validateRoomSketch({ ...sketchOf(scaled), ...change }), /Invalid room sketch scale/);
  }
});

test('location-aware label helpers disambiguate duplicate rooms, floors and devices across and within floors', () => {
  const directory = {
    schemaVersion: 2,
    revision: 'label-r',
    floors: [
      { id: 'upper', name: 'Upstairs' },
      { id: 'ground', name: 'Ground floor' },
    ],
    rooms: [
      { id: 'r-g-closet-b', floorId: 'ground', name: 'Closet' },
      { id: 'r-u-bath', floorId: 'upper', name: 'Bath' },
      { id: 'r-g-closet-a', floorId: 'ground', name: 'Closet' },
      { id: 'r-g-bath', floorId: 'ground', name: 'Bath' },
      { id: 'r-g-literal-none', floorId: 'ground', name: 'No room' },
    ],
    breakers: [
      { id: 'b1', panelId: 'main', positions: ['1'], name: 'Lighting', panelLabel: null, amps: 15, poles: 1 },
    ],
    panelSettings: { roomId: 'r-g-closet-b', slotCount: 12 },
    points: [
      { id: 'p-u-bath', floorId: 'upper', roomId: 'r-u-bath', name: 'Ceiling light', kind: 'Light',
        assignment: { breakerId: 'b1', confidence: 'inferred', evidence: null } },
      { id: 'p-g-bath-2', floorId: 'ground', roomId: 'r-g-bath', name: 'Ceiling light', kind: 'Light',
        assignment: { breakerId: 'b1', confidence: 'inferred', evidence: null } },
      { id: 'p-g-bath-1', floorId: 'ground', roomId: 'r-g-bath', name: 'Ceiling light', kind: 'Light',
        assignment: { breakerId: 'b1', confidence: 'verified', evidence: null } },
      { id: 'p-g-closet-b', floorId: 'ground', roomId: 'r-g-closet-b', name: 'Ceiling light', kind: 'Light',
        assignment: { breakerId: 'b1', confidence: 'inferred', evidence: null } },
      { id: 'p-g-closet-a', floorId: 'ground', roomId: 'r-g-closet-a', name: 'Ceiling light', kind: 'Light',
        assignment: { breakerId: 'b1', confidence: 'inferred', evidence: null } },
      { id: 'p-g-unassigned-b', floorId: 'ground', roomId: null, name: 'Ceiling light', kind: 'Light',
        assignment: { breakerId: 'b1', confidence: 'inferred', evidence: null } },
      { id: 'p-g-unassigned-a', floorId: 'ground', roomId: null, name: 'Ceiling light', kind: 'Light',
        assignment: { breakerId: 'b1', confidence: 'inferred', evidence: null } },
      { id: 'p-g-literal-none', floorId: 'ground', roomId: 'r-g-literal-none', name: 'Ceiling light', kind: 'Light',
        assignment: { breakerId: 'b1', confidence: 'inferred', evidence: null } },
      { id: 'p-u-unassigned', floorId: 'upper', roomId: null, name: 'Hall outlet', kind: 'Outlet',
        assignment: null },
      { id: 'p-switch', floorId: 'ground', roomId: null, name: 'Hall switch', kind: 'Switch',
        assignment: null },
    ],
  };
  const snapshot = structuredClone(directory);
  validate(directory);

  const allRooms = roomChoices(directory, { reserved: ['Any room', unassignedRoomLabel] });
  assert.deepEqual(allRooms, [
    { id: 'r-g-bath', label: 'Bath · Ground floor' },
    { id: 'r-g-closet-a', label: 'Closet · Ground floor (room 1)' },
    { id: 'r-g-closet-b', label: 'Closet · Ground floor (room 2)' },
    { id: 'r-g-literal-none', label: 'No room · Ground floor' },
    { id: 'r-u-bath', label: 'Bath · Upstairs' },
  ]);
  // Filtering by floor keeps the exact same stable labels as the cross-floor selector.
  assert.deepEqual(
    roomChoices(directory, { floorId: 'ground', reserved: [unassignedRoomLabel] }),
    allRooms.slice(0, 4),
  );
  assert.deepEqual(
    roomChoices(directory, { floorId: 'upper', reserved: [unassignedRoomLabel] }),
    allRooms.slice(4),
  );

  // Local room labels reserve "No room" so a literal room cannot collide with unassigned room.
  const localRooms = localRoomLabels(directory);
  assert.equal(localRooms.get('r-g-bath'), 'Bath');
  assert.equal(localRooms.get('r-g-closet-a'), 'Closet (room 1)');
  assert.equal(localRooms.get('r-g-closet-b'), 'Closet (room 2)');
  assert.equal(localRooms.get('r-g-literal-none'), 'No room (room 1)');
  assert.equal(localRooms.get('r-u-bath'), 'Bath');

  // Room action labels are unique across and within floors.
  const actions = roomActionLabels(directory);
  assert.equal(actions.get('r-g-bath'), 'Bath on Ground floor');
  assert.equal(actions.get('r-u-bath'), 'Bath on Upstairs');
  assert.equal(actions.get('r-g-closet-a'), 'Closet (room 1) on Ground floor');
  assert.equal(actions.get('r-g-closet-b'), 'Closet (room 2) on Ground floor');
  assert.equal(actions.get('r-g-literal-none'), 'No room (room 1) on Ground floor');

  // Location formatting explicitly handles unassigned rooms.
  assert.equal(locationLabel(directory, 'ground', null), 'Ground floor · No room');
  assert.equal(locationLabel(directory, 'ground', 'r-g-closet-b'), 'Ground floor · Closet (room 2)');

  // Device labels are globally unique, location-aware, and handle unassigned & duplicate rooms.
  const labels = deviceLabels(directory);
  assert.equal(labels.get('p-g-bath-1').label, 'Ceiling light · Ground floor · Bath (device 1)');
  assert.equal(labels.get('p-g-bath-2').label, 'Ceiling light · Ground floor · Bath (device 2)');
  assert.equal(labels.get('p-g-bath-1').shortName, 'Ceiling light (device 1)');
  assert.equal(labels.get('p-g-bath-2').shortName, 'Ceiling light (device 2)');
  assert.equal(labels.get('p-u-bath').label, 'Ceiling light · Upstairs · Bath');
  assert.equal(labels.get('p-u-bath').shortName, 'Ceiling light');
  assert.equal(labels.get('p-g-closet-a').label, 'Ceiling light · Ground floor · Closet (room 1)');
  assert.equal(labels.get('p-g-closet-b').label, 'Ceiling light · Ground floor · Closet (room 2)');
  assert.equal(labels.get('p-g-unassigned-a').label, 'Ceiling light · Ground floor · No room (device 1)');
  assert.equal(labels.get('p-g-unassigned-b').label, 'Ceiling light · Ground floor · No room (device 2)');
  assert.equal(labels.get('p-g-literal-none').label, 'Ceiling light · Ground floor · No room (room 1)');
  assert.equal(labels.get('p-u-unassigned').label, 'Hall outlet · Upstairs · No room');
  assert.equal(new Set([...labels.values()].map(item => item.label.toLowerCase())).size, directory.points.length);

  // Switch target groups disambiguate duplicate rooms and literal "No room".
  assert.deepEqual(targetGroups(directory, 'p-switch').map(group => group.name), [
    'Ground floor · No room',
    'Ground floor · Bath',
    'Ground floor · Closet (room 1)',
    'Ground floor · Closet (room 2)',
    'Ground floor · No room (room 1)',
    'Upstairs · Bath',
    'Upstairs · No room',
  ]);

  // Panel card keeps duplicate same-floor rooms separate and uses the disambiguated panel location.
  const card = panelCardProjection(directory);
  assert.equal(card.location, 'Closet · Ground floor (room 2)');
  assert.ok(card.rows[0].odd.circuit.areas.some(area => area.area === 'Closet (room 1) · Ground floor'));
  assert.ok(card.rows[0].odd.circuit.areas.some(area => area.area === 'Closet (room 2) · Ground floor'));

  // Reversing input arrays produces the exact same labels for every ID, without mutating input data.
  const reversed = {
    ...directory,
    floors: [...directory.floors].reverse(),
    rooms: [...directory.rooms].reverse(),
    points: [...directory.points].reverse(),
  };
  assert.deepEqual(roomChoices(reversed, { reserved: ['Any room', unassignedRoomLabel] }), allRooms);
  assert.deepEqual([...deviceLabels(reversed).entries()], [...labels.entries()]);
  assert.deepEqual(directory, snapshot);
});

test('label helpers handle duplicate floor names, reserved options, and literal ordinal collisions', () => {
  const directory = {
    floors: [
      { id: 'f-b', name: 'Annex' },
      { id: 'f-a', name: 'Annex' },
      { id: 'f-lit', name: 'Annex (floor 1)' },
      { id: 'f-any', name: 'Any floor' },
    ],
    rooms: [
      { id: 'r-1', floorId: 'f-a', name: 'Closet' },
      { id: 'r-2', floorId: 'f-b', name: 'Closet' },
    ],
    points: [
      { id: 'p-1', floorId: 'f-a', roomId: 'r-1', name: 'Lamp', kind: 'Light', assignment: null },
      { id: 'p-2', floorId: 'f-a', roomId: 'r-1', name: 'Lamp', kind: 'Outlet', assignment: null },
      { id: 'p-lit', floorId: 'f-a', roomId: 'r-1', name: 'Lamp (device 1)', kind: 'Light', assignment: null },
      { id: 'p-ws', floorId: 'f-a', roomId: 'r-1', name: 'Lamp   (device 2)', kind: 'Light', assignment: null },
    ],
  };

  assert.deepEqual(floorChoices(directory, ['Any floor']), [
    { id: 'f-a', label: 'Annex (floor 2)' },
    { id: 'f-b', label: 'Annex (floor 3)' },
    { id: 'f-lit', label: 'Annex (floor 1)' },
    { id: 'f-any', label: 'Any floor (floor 1)' },
  ]);

  // Duplicate floors disambiguate rooms on each floor automatically.
  assert.deepEqual(roomChoices(directory), [
    { id: 'r-1', label: 'Closet · Annex (floor 2)' },
    { id: 'r-2', label: 'Closet · Annex (floor 3)' },
  ]);

  // Literal "(device 1)" and whitespace-equivalent "(device 2)" are preserved and skipped by fallbacks.
  const labels = deviceLabels(directory);
  assert.equal(labels.get('p-lit').shortName, 'Lamp (device 1)');
  assert.equal(labels.get('p-ws').shortName, 'Lamp   (device 2)');
  assert.equal(labels.get('p-1').shortName, 'Lamp (device 3)');
  assert.equal(labels.get('p-2').shortName, 'Lamp (device 4)');
  assert.equal(labels.get('p-1').label, 'Lamp · Annex (floor 2) · Closet (device 3)');
  assert.equal(labels.get('p-2').label, 'Lamp · Annex (floor 2) · Closet (device 4)');
});

test('panel map pin and disambiguated room settings preserve IDs, clear pin across same-named rooms, and keep print allowlist', () => {
  let directory = setBlankSketch(emptyDirectory(), 'ground', true);
  directory = {
    ...directory,
    rooms: [
      { id: 'r-closet-b', floorId: 'ground', name: 'Closet' },
      { id: 'r-closet-a', floorId: 'ground', name: 'Closet' },
    ],
  };
  assert.deepEqual(panelRoomChoices(directory), [
    { id: 'r-closet-a', label: 'Closet · Ground floor (room 1)' },
    { id: 'r-closet-b', label: 'Closet · Ground floor (room 2)' },
  ]);
  const assigned = applyPanelSettings(directory, { roomId: 'r-closet-b', slotCount: 20 });
  const placed = setPanelPlacement(assigned, { x: 0.7, y: 0.6 });
  assert.deepEqual(placed.panelSettings, { roomId: 'r-closet-b', slotCount: 20, placement: { x: 0.7, y: 0.6 } });
  // Keeping the same duplicate room while changing slot count retains the panel pin.
  const resized = applyPanelSettings(placed, { roomId: 'r-closet-b', slotCount: 24 });
  assert.deepEqual(resized.panelSettings, { roomId: 'r-closet-b', slotCount: 24, placement: { x: 0.7, y: 0.6 } });
  // Panel-door card shows the disambiguated room label without leaking placement coordinates or IDs.
  const card = panelCardProjection(resized);
  assert.equal(card.location, 'Closet · Ground floor (room 2)');
  assert.doesNotMatch(JSON.stringify(card), /placement|r-closet/);
  // Moving the panel to the other same-named room on the same floor clears the pin and keeps literal room names.
  const moved = applyPanelSettings(resized, { roomId: 'r-closet-a', slotCount: 24 });
  assert.deepEqual(moved.panelSettings, { roomId: 'r-closet-a', slotCount: 24 });
  assert.deepEqual(moved.rooms.map(r => [r.id, r.name]), [['r-closet-b', 'Closet'], ['r-closet-a', 'Closet']]);
});

test('room summaries count recorded device, circuit and unassigned links only', () => {
  const directory = {
    schemaVersion: 2,
    revision: 'room-summary-r',
    floors: [
      { id: 'ground', name: 'Ground floor', sketch: { width: 1000, height: 750, rooms: [
        { roomId: 'kitchen', x: 80, y: 90, width: 300, height: 220 },
      ] } },
      { id: 'upper', name: 'Upstairs' },
    ],
    rooms: [
      { id: 'closet-b', floorId: 'ground', name: 'Closet' },
      { id: 'kitchen', floorId: 'ground', name: 'Kitchen' },
      { id: 'closet-a', floorId: 'ground', name: 'Closet' },
      { id: 'empty', floorId: 'upper', name: 'Loft' },
    ],
    breakers: [
      { id: 'b-outlets', panelId: 'main', positions: ['4'], name: 'Outlets', panelLabel: null, amps: 20, poles: 1 },
      { id: 'b-lights', panelId: 'main', positions: ['2'], name: 'Lights', panelLabel: null, amps: 15, poles: 1 },
    ],
    panelSettings: { roomId: 'kitchen', slotCount: null },
    points: [
      { id: 'p-kitchen-light', floorId: 'ground', roomId: 'kitchen', name: 'Island light', kind: 'Light',
        placement: { x: 0.2, y: 0.3 },
        assignment: { breakerId: 'b-lights', confidence: 'verified', evidence: 'Fictional check' } },
      { id: 'p-kitchen-open', floorId: 'ground', roomId: 'kitchen', name: 'Pantry outlet', kind: 'Outlet',
        assignment: null },
      { id: 'p-closet-a', floorId: 'ground', roomId: 'closet-a', name: 'Closet light', kind: 'Light',
        assignment: { breakerId: 'b-lights', confidence: 'inferred', evidence: null } },
      { id: 'p-closet-b', floorId: 'ground', roomId: 'closet-b', name: 'Closet outlet', kind: 'Outlet',
        assignment: { breakerId: 'b-outlets', confidence: 'inferred', evidence: null } },
      { id: 'p-none', floorId: 'ground', roomId: null, name: 'Hall outlet', kind: 'Outlet',
        assignment: { breakerId: 'b-outlets', confidence: 'inferred', evidence: null } },
    ],
  };
  const snapshot = structuredClone(directory);
  validate(directory);

  const kitchen = summarizeRoom(directory, 'kitchen');
  assert.deepEqual(kitchen, {
    roomId: 'kitchen', floorId: 'ground', deviceCount: 2, unassignedCount: 1,
    circuits: [{ breakerId: 'b-lights', deviceCount: 1 }], panelRoom: true,
  });
  assert.equal(roomSummaryText(kitchen), '2 devices · 1 circuit · 1 unassigned');

  // Duplicate room names stay separate records; sketch rectangles and pins do not add devices.
  assert.deepEqual(summarizeRoom(directory, 'closet-a'), {
    roomId: 'closet-a', floorId: 'ground', deviceCount: 1, unassignedCount: 0,
    circuits: [{ breakerId: 'b-lights', deviceCount: 1 }], panelRoom: false,
  });
  assert.deepEqual(summarizeRoom(directory, 'closet-b'), {
    roomId: 'closet-b', floorId: 'ground', deviceCount: 1, unassignedCount: 0,
    circuits: [{ breakerId: 'b-outlets', deviceCount: 1 }], panelRoom: false,
  });
  assert.deepEqual(summarizeRoom(directory, 'empty'), {
    roomId: 'empty', floorId: 'upper', deviceCount: 0, unassignedCount: 0, circuits: [], panelRoom: false,
  });
  assert.equal(roomSummaryText(summarizeRoom(directory, 'empty')), '0 devices · 0 circuits · 0 unassigned');
  assert.equal(summarizeRoom(directory, 'missing'), null);

  const summaries = roomSummaries(directory);
  assert.deepEqual([...summaries.keys()].sort(), ['closet-a', 'closet-b', 'empty', 'kitchen']);
  assert.equal(summaries.get('kitchen').panelRoom, true);
  assert.equal([...summaries.values()].filter(item => item.panelRoom).length, 1);

  // Devices with no room stay out of every room summary, even when they share a circuit.
  assert.equal([...summaries.values()].reduce((sum, item) => sum + item.deviceCount, 0), 4);

  const reversed = {
    ...directory,
    rooms: [...directory.rooms].reverse(),
    points: [...directory.points].reverse(),
    breakers: [...directory.breakers].reverse(),
  };
  assert.deepEqual(summarizeRoom(reversed, 'kitchen'), kitchen);
  assert.deepEqual(directory, snapshot);
});

test('pointer pin target resolution aligns hover and click across neighboring, overlapping, and panel markers', () => {
  const circlePin = (target, cx, cy, pressed = false) => ({
    target,
    marker: { left: cx - 14, top: cy - 14, width: 28, height: 28 },
    hit: { left: cx - 22, top: cy - 22, width: 44, height: 44 },
    circular: true,
    pressed,
  });
  const rectPin = (target, cx, cy, width, height, hitWidth = Math.max(44, width + 8), pressed = false) => ({
    target,
    marker: { left: cx - width / 2, top: cy - height / 2, width, height },
    hit: { left: cx - hitWidth / 2, top: cy - 22, width: hitWidth, height: 44 },
    circular: false,
    pressed,
  });

  // 32px neighbor pair: B's invisible 44px box covers +10..+14px of A's visible 28px circle.
  const pair32 = [circlePin('A', 100, 100), rectPin('B', 132, 100, 28, 28, 44)];
  assert.equal(resolvePointerPinTarget(pair32, 111, 100), 'A');
  assert.equal(resolvePointerPinTarget(pair32, 115, 100), 'A');
  assert.equal(resolvePointerPinTarget(pair32, 117, 100), 'B');
  assert.equal(resolvePointerPinTarget(pair32, 121, 100), 'B');
  assert.equal(resolvePointerPinTarget(pair32, 81, 100), 'A');
  assert.equal(resolvePointerPinTarget(pair32, 50, 100), null);

  // 24px overlapping visible markers: nearest center wins; exact midpoint tie prefers pressed, else topmost.
  const pair24 = [circlePin('A', 100, 100), circlePin('B', 124, 100)];
  assert.equal(resolvePointerPinTarget(pair24, 111, 100), 'A');
  assert.equal(resolvePointerPinTarget(pair24, 113, 100), 'B');
  assert.equal(resolvePointerPinTarget(pair24, 112, 100), 'B');
  const pair24PressedA = [circlePin('A', 100, 100, true), circlePin('B', 124, 100, false)];
  assert.equal(resolvePointerPinTarget(pair24PressedA, 112, 100), 'A');

  // Panel (49x26) + adjacent device pair: device's transparent 44px hit box overlaps panel's right edge.
  const panelPair = [rectPin('Panel', 100, 100, 49, 26, 56), circlePin('Dev', 142, 100)];
  assert.equal(resolvePointerPinTarget(panelPair, 123, 100), 'Panel');
  assert.equal(resolvePointerPinTarget(panelPair, 125.5, 100), 'Panel');
  assert.equal(resolvePointerPinTarget(panelPair, 127.5, 100), 'Dev');
  assert.equal(resolvePointerPinTarget(panelPair, 132, 100), 'Dev');
});

test('placement percent formatting and narrow zoomed coordinate conversion stay exact and bounded', () => {
  // Eliminates IEEE-754 noise on stored coordinates and normalizes signed zero.
  assert.equal(formatPercent(0.29, 10), '29');
  assert.equal(formatPercent(0.14, 10), '14');
  assert.equal(formatPercent(-0, 2), '0');
  assert.equal(formatPercent(0, 2), '0');
  assert.equal(formatPercent(1, 2), '100');
  assert.equal(formatPercent(1 / 3, 2), '33.33');

  assert.deepEqual(placementPercentFields(undefined, 10), { x: '', y: '' });
  assert.deepEqual(placementPercentFields({ x: -0.01, y: 0.5 }, 10), { x: '', y: '' });
  assert.deepEqual(placementPercentFields({ x: Number.NaN, y: 0.5 }, 10), { x: '', y: '' });
  const storedFields = placementPercentFields({ x: 0.29, y: 0.14 }, 10);
  assert.deepEqual(storedFields, { x: '29', y: '14' });
  assert.deepEqual(percentPosition(Number(storedFields.x), Number(storedFields.y)), { x: 0.29, y: 0.14 });

  // Narrow-screen zoomed/scrolled image stage maps edge taps cleanly and rejects outer viewport padding.
  const zoomedNarrowRect = { left: -120, top: -60, width: 720, height: 468 };
  assert.deepEqual(pointOnImage(-120, -60, zoomedNarrowRect), { x: 0, y: 0 });
  assert.deepEqual(pointOnImage(600, 408, zoomedNarrowRect), { x: 1, y: 1 });
  assert.deepEqual(pointOnImage(240, 174, zoomedNarrowRect), { x: 0.5, y: 0.5 });
  assert.equal(pointOnImage(-121, 100, zoomedNarrowRect), null);
  assert.equal(pointOnImage(240, 409, zoomedNarrowRect), null);
});

test('floor levels order the house, default to ground, and survive unrelated edits', () => {
  const add = (data, name, level) => applyEdit(data, { type: 'floor', name, level });
  const data = add(add(add(emptyDirectory(), 'Basement', -1), 'Attic', 2), 'Garage', 0);
  assert.deepEqual(floorsFromTop(data.floors).map(floor => floor.name), ['Attic', 'Garage', 'Ground floor', 'Basement']);
  // Ground level is the default and is not stored, so untouched workspaces stay byte-compatible.
  assert.equal(Object.hasOwn(data.floors.find(floor => floor.name === 'Garage'), 'level'), false);
  assert.equal(nextLevel(data.floors), 3);
  assert.equal(nextLevel([{ id: 'top', name: 'Top', level: 99 }]), 99);
  assert.equal(startingFloor(data.floors).name, 'Garage');
  assert.equal(startingFloor(data.floors.filter(floor => floorLevel(floor))).name, 'Basement');

  const attic = data.floors.find(floor => floor.name === 'Attic');
  const find = next => next.floors.find(floor => floor.id === attic.id);
  assert.deepEqual(find(applyEdit(data, { type: 'floor', id: attic.id, name: 'Loft' })), { id: attic.id, name: 'Loft', level: 2 });
  assert.equal(find(setBlankSketch(data, attic.id, true)).level, 2);
  assert.deepEqual(find(applyEdit(data, { type: 'floor', id: attic.id, name: 'Attic', level: 0 })), { id: attic.id, name: 'Attic' });
  for (const level of [1.5, NaN, 100, -100, '1']) assert.throws(() => add(data, 'Bad', level), /whole number from -99 to 99/);
});

test('full backup carries floor levels and older or directory-only backups cannot drop them', async () => {
  const flat = emptyDirectory();
  const tall = applyEdit(flat, { type: 'floor', name: 'Attic', level: 2 });
  const text = await exportWorkspace(tall);
  const restored = replacementFromWorkspace(tall, await decodePortableBackup(text, fixtureImageDecoder));
  assert.deepEqual(restored.floors, tall.floors);
  // Version 6 files carry sketch scales but predate floor levels.
  await assert.rejects(() => decodePortableBackup(JSON.stringify({ ...JSON.parse(text), version: 6 }), fixtureImageDecoder),
    /Invalid floor level/);
  const v6 = await decodePortableBackup(
    JSON.stringify({ ...JSON.parse(await exportWorkspace(flat)), version: 6 }), fixtureImageDecoder);
  assert.deepEqual(replacementFromWorkspace(flat, v6).floors, flat.floors);
  assert.throws(() => replacementFromWorkspace(tall, v6), /cannot replace floor levels/);
  assert.equal(exportBackup(flat).partial, false);
  assert.equal(exportBackup(tall).partial, true);
  assert.throws(() => replacementFromBackup(tall, decodeBackup(exportBackup(flat).text)), /cannot replace/);
});

test('isometric projection keeps rooms inside their floor slab', () => {
  const points = rect => isometricRectangle(rect).split(' ').map(pair => pair.split(',').map(Number));
  const slab = points({ x: 0, y: 0, width: 1000, height: 750 });
  assert.deepEqual(slab, [[649.5, 0], [1515.5, 500], [866, 875], [0, 375]]);
  assert.deepEqual(points({ x: 500, y: 375, width: 500, height: 375 })[2], slab[2]);
});
