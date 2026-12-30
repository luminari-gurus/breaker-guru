import { floorLabels, localRoomLabels, stableByName, unassignedRoomLabel } from './labels.js';
import { canBeControlled, requireDeviceList, validate, type Directory, type Point, type SwitchDetails } from './model.js';
import { exactKeys, indexedArrayOnly } from './record-shape.js';
import { byName } from './query.js';

export function controlLinks(directory: Directory, id: string) {
  const point = directory.points.find(item => item.id === id);
  const targets = new Set(point?.switchDetails?.targets);
  return {
    controls: directory.points.filter(item => targets.has(item.id)).sort(byName),
    controlledBy: directory.points.filter(item => item.switchDetails?.targets.includes(id)).sort(byName),
  };
}

function requireSwitch(directory: Directory, id: string): Point {
  const point = directory.points.find(item => item.id === id);
  if (point?.kind !== 'Switch') throw new Error('Choose an existing switch.');
  return point;
}

/** Eligible targets by location: the switch's own room, then its floor, then the rest by name. */
export function targetGroups(directory: Directory, id: string) {
  const origin = requireSwitch(directory, id);
  const eligible = directory.points.filter(item => canBeControlled(item.kind)).sort(stableByName);
  return locationGroups(directory, origin, eligible);
}

function requireControlledDevice(directory: Directory, id: string) {
  const point = directory.points.find(item => item.id === id);
  if (!point || !canBeControlled(point.kind)) throw new Error('Choose a light, outlet, or hardwired device.');
  return point;
}

export function controllerGroups(directory: Directory, id: string) {
  const origin = requireControlledDevice(directory, id);
  return locationGroups(directory, origin, directory.points.filter(item => item.kind === 'Switch').sort(stableByName));
}

function locationGroups(directory: Directory, origin: Point, eligible: Point[]) {
  const floorsById = floorLabels(directory);
  const roomsById = localRoomLabels(directory);
  const floors = [...directory.floors].sort(stableByName);
  const groups = floors.flatMap(floor => {
    const floorName = floorsById.get(floor.id) ?? floor.name;
    const rooms = directory.rooms.filter(room => room.floorId === floor.id).sort(stableByName);
    return [...rooms, null].map(room => ({
      name: floorName + ' · ' + (room ? roomsById.get(room.id) ?? room.name : unassignedRoomLabel),
      rank: floor.id !== origin.floorId ? 2 : (room?.id ?? null) !== origin.roomId ? 1 : 0,
      points: eligible.filter(item => item.floorId === floor.id && item.roomId === (room?.id ?? null)),
    }));
  });
  return groups.filter(group => group.points.length).sort((a, b) => a.rank - b.rank)
    .map(({ name, points }) => ({ name, points }));
}

export function requireEditableControls(point: Point) {
  const details = point.switchDetails;
  if (details && (!exactKeys(details, ['role', 'style', 'targets']) || !indexedArrayOnly(details.targets))) {
    throw new Error('This workspace contains switch data this version cannot safely edit. Open a version that supports it.');
  }
}

/** Deleting a device discards its whole record, so refuse when any part of it is unknown. */
export function requireRemovableDevice(point: Point) {
  requireEditableControls(point);
  const { placement, switchDetails: _controls, ...record } = point;
  if (!exactKeys(record, ['id', 'floorId', 'roomId', 'name', 'kind', 'assignment']) ||
      (placement && !exactKeys(placement, ['x', 'y'])) ||
      (point.assignment && !exactKeys(point.assignment, ['breakerId', 'confidence', 'evidence']))) {
    throw new Error('This version cannot safely delete ' + point.name + '. Open a version that supports it.');
  }
}

function withControls(point: Point, details: SwitchDetails): Point {
  requireEditableControls(point);
  const { switchDetails: _old, ...base } = point;
  return details.role === null && details.style === null && details.targets.length === 0
    ? base : { ...base, switchDetails: { role: details.role, style: details.style, targets: [...details.targets] } };
}

export function setSwitchControls(directory: Directory, id: string, details: SwitchDetails): Directory {
  const point = requireSwitch(directory, id);
  requireDeviceList(directory);
  const nextPoint = withControls(point, details);
  const next: Directory = {
    ...directory, revision: crypto.randomUUID(),
    points: directory.points.map(item => item.id === id ? nextPoint : item),
  };
  validate(next);
  return next;
}

/** Replace only edges ending at this device, in one directory revision. */
export function setControllingSwitches(directory: Directory, id: string, ids: readonly string[]): Directory {
  requireControlledDevice(directory, id);
  requireDeviceList(directory);
  const selected = new Set(ids);
  if (selected.size !== ids.length) throw new Error('Choose each switch only once.');
  const points = directory.points.map(point => {
    if (point.kind !== 'Switch') return point;
    const wanted = selected.delete(point.id);
    const details = point.switchDetails ?? { role: null, style: null, targets: [] };
    if (details.targets.includes(id) === wanted) return point;
    const targets = wanted ? [...details.targets, id] : details.targets.filter(target => target !== id);
    return withControls(point, { ...details, targets });
  });
  if (selected.size) throw new Error('Choose existing switches only.');
  const next = { ...directory, revision: crypto.randomUUID(), points };
  validate(next);
  return next;
}

export function previewDeleteSwitch(directory: Directory, id: string) {
  return { point: requireSwitch(directory, id), controls: controlLinks(directory, id).controls };
}

export function deleteSwitch(directory: Directory, id: string): Directory {
  requireRemovableDevice(requireSwitch(directory, id));
  requireDeviceList(directory);
  // A switch can be a source, never a target. Removing that source removes
  // only its own outgoing links, not its controlled records or other sources.
  const next = { ...directory, revision: crypto.randomUUID(),
    points: directory.points.filter(point => point.id !== id) };
  validate(next);
  return next;
}
