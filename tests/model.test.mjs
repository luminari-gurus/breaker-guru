import assert from 'node:assert/strict';
import test from 'node:test';
import { applyEdit, emptyDirectory, validate } from '../dist/model.js';

const breaker = { kind: 'breaker', position: ' 2 ', name: ' Reading nook ', amps: null };
const outlet = { kind: 'outlet', name: 'West wall', breakerId: null };

test('an outlet can predate a breaker; edits preserve both IDs and the link', () => {
  const first = applyEdit(emptyDirectory(), outlet);
  const second = applyEdit(first, breaker);
  const outletId = first.outlets[0].id;
  const breakerId = second.breakers[0].id;
  assert.equal(second.breakers[0].amps, null);
  assert.equal(second.breakers[0].position, '2');
  assert.equal(second.breakers[0].name, 'Reading nook');
  const linked = applyEdit(second, { ...outlet, id: outletId, breakerId });
  const edited = applyEdit(linked, { ...breaker, id: breakerId, name: 'Study', amps: 15 });
  assert.equal(edited.breakers[0].id, breakerId);
  assert.equal(edited.outlets[0].id, outletId);
  assert.equal(edited.outlets[0].breakerId, breakerId);
  assert.equal(first.outlets[0].breakerId, null);
  assert.equal(first.breakers.length, 0);
  assert.notEqual(edited.revision, linked.revision);
  const unlinked = applyEdit(edited, { ...outlet, id: outletId });
  assert.equal(unlinked.outlets[0].breakerId, null);
  assert.equal(unlinked.breakers.length, 1);
});

test('invalid edits cannot create missing records or links', () => {
  const directory = applyEdit(emptyDirectory(), outlet);
  const id = directory.outlets[0].id;
  assert.throws(() => applyEdit(directory, { ...breaker, id }), /not found/);
  assert.throws(() => applyEdit(directory, { ...outlet, id: 'missing' }), /not found/);
  assert.throws(() => applyEdit(directory, { ...outlet, breakerId: id }), /Unknown breaker/);
  assert.throws(() => applyEdit(directory, { ...outlet, name: '   ' }), /name/);
  assert.throws(() => applyEdit(directory, { ...breaker, position: '' }), /position/);
});

test('rating is optional, but supplied values must be finite and positive', () => {
  for (const amps of [0, -1, Number.NaN, Infinity, '15', undefined]) {
    assert.throws(() => applyEdit(emptyDirectory(), { ...breaker, amps }), /rating/);
  }
});

test('positions are unique within the panel, including case and outer whitespace', () => {
  const directory = applyEdit(emptyDirectory(), { ...breaker, position: '1A' });
  assert.throws(() => applyEdit(directory, { ...breaker, position: ' 1a ' }), /in use/);
});

test('reject unreadable snapshots, duplicate IDs and invalid references', () => {
  const directory = applyEdit(applyEdit(emptyDirectory(), breaker), outlet);
  const b = directory.breakers[0];
  const o = directory.outlets[0];
  for (const bad of [
    null, {}, { ...directory, revision: 5 }, { ...directory, breakers: [null] },
    { ...directory, breakers: [{ ...b, panelId: 'other' }] },
    { ...directory, outlets: [{ ...o, floorId: 'wrong' }] },
    { ...directory, outlets: [{ ...o, id: b.id }] },
    { ...directory, outlets: [{ ...o, breakerId: 'missing' }] },
  ]) assert.throws(() => validate(bad));
});
