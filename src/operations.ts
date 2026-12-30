import { requireDeviceList, validate, type Directory, type Point, type Room } from './model.js';
import { panelRoom } from './panel-positions.js';
import { byName } from './query.js';
import { exactKeys, indexedArrayOnly } from './record-shape.js';
import { validateRoomSketch } from './room-sketch.js';
import { controlLinks, requireEditableControls, requireRemovableDevice } from './switches.js';

export function previewBulk(directory: Directory, ids: readonly string[]) {
  const selected = new Set(ids);
  const points = directory.points.filter(point => selected.has(point.id)).sort(byName);
  if (!points.length || points.length !== ids.length) {
    throw new Error('Select existing devices once each.');
  }
  return { points, conflicts: points.filter(point => point.assignment !== null) };
}

export function bulkAssign(directory: Directory, ids: readonly string[], breakerId: string): Directory {
  const { conflicts } = previewBulk(directory, ids);
  if (!directory.breakers.some(breaker => breaker.id === breakerId)) throw new Error('Choose an existing breaker.');
  if (conflicts.length) throw new Error('Deselect already assigned devices.');
  requireDeviceList(directory);
  const selected = new Set(ids);
  const next: Directory = {
    ...directory,
    revision: crypto.randomUUID(),
    points: directory.points.map(point => selected.has(point.id)
      ? { ...point, assignment: { breakerId, confidence: 'inferred', evidence: null } }
      : point),
  };
  validate(next);
  return next;
}

export function previewVerify(directory: Directory, id: string) {
  const point = directory.points.find(record => record.id === id);
  if (!point) throw new Error('Device not found.');
  const { assignment } = point;
  const breaker = directory.breakers.find(record => record.id === assignment?.breakerId);
  if (!assignment || !breaker) throw new Error('Assign a breaker before marking this device verified.');
  if (assignment.confidence !== 'inferred') throw new Error('This device is already verified.');
  const location = [directory.floors.find(record => record.id === point.floorId)?.name,
    directory.rooms.find(record => record.id === point.roomId)?.name].filter(name => name !== undefined);
  return { point: { ...point, assignment }, breaker, location };
}

/** Verifies one device's existing inferred link. Deliberately has no bulk form. */
export function verifyAssignment(directory: Directory, id: string, evidence: string): Directory {
  const { point } = previewVerify(directory, id);
  requireDeviceList(directory);
  const next: Directory = {
    ...directory,
    revision: crypto.randomUUID(),
    points: directory.points.map(record => record.id === id
      ? { ...record, assignment: { ...point.assignment, confidence: 'verified', evidence: evidence.trim() || null } }
      : record),
  };
  validate(next);
  return next;
}

/**
 * What saving a device's current breaker selection would erase from its recorded
 * assignment, so the editor can warn before saving. Null when the selection keeps
 * the recorded assignment, or when nothing is recorded that would be lost.
 */
export function previewClearedEvidence(
  directory: Directory, pointId: string | undefined, nextBreakerId: string | null,
) {
  const previous = directory.points.find(point => point.id === pointId)?.assignment;
  if (!previous || previous.breakerId === nextBreakerId) return null;
  const cleared = [
    ...(previous.confidence === 'verified' ? ['verified status'] : []),
    ...(previous.evidence ? ['evidence note'] : []),
  ];
  if (!cleared.length) return null;
  return { breaker: directory.breakers.find(b => b.id === previous.breakerId) ?? null, cleared };
}

export function previewDeleteBreaker(directory: Directory, breakerId: string) {
  const breaker = directory.breakers.find(record => record.id === breakerId);
  if (!breaker) throw new Error('Breaker not found.');
  const points = directory.points.filter(point => point.assignment?.breakerId === breakerId).sort(byName);
  return { breaker, points };
}

export function deleteBreaker(directory: Directory, breakerId: string): Directory {
  const { breaker, points } = previewDeleteBreaker(directory, breakerId);
  const { physicalSlots, ...record } = breaker;
  if (!indexedArrayOnly(directory.breakers) || !indexedArrayOnly(breaker.positions) ||
      (physicalSlots && !indexedArrayOnly(physicalSlots)) ||
      !exactKeys(record, ['id', 'panelId', 'name', 'positions', 'panelLabel', 'amps', 'poles']) ||
      points.some(point => !exactKeys(point.assignment, ['breakerId', 'confidence', 'evidence']))) {
    throw new Error('This version cannot safely delete this breaker and its links. Open a version that supports them.');
  }
  if (points.length) requireDeviceList(directory);
  const affected = new Set(points.map(point => point.id));
  const next: Directory = {
    ...directory,
    revision: crypto.randomUUID(),
    breakers: directory.breakers.filter(breaker => breaker.id !== breakerId),
    points: points.length ? directory.points.map(point => affected.has(point.id) ? { ...point, assignment: null } : point)
      : directory.points,
  };
  validate(next);
  return next;
}

function stripSwitchTargets(point: Point, removedIds: ReadonlySet<string>): Point {
  const details = point.switchDetails;
  if (!details || !details.targets.some(targetId => removedIds.has(targetId))) return point;
  requireEditableControls(point);
  const targets = details.targets.filter(targetId => !removedIds.has(targetId));
  const { switchDetails: _old, ...base } = point;
  return details.role === null && details.style === null && targets.length === 0
    ? base
    : { ...base, switchDetails: { role: details.role, style: details.style, targets } };
}

export function previewDeleteDevice(directory: Directory, id: string) {
  const point = directory.points.find(record => record.id === id);
  if (!point) throw new Error('Device not found.');
  if (point.kind === 'Switch') throw new Error('Use switch deletion to remove a switch.');
  const breaker = directory.breakers.find(item => item.id === point.assignment?.breakerId) ?? null;
  const controlledBy = controlLinks(directory, id).controlledBy;
  return { point, breaker, controlledBy };
}

export function deleteDevice(directory: Directory, id: string): Directory {
  const { point } = previewDeleteDevice(directory, id);
  requireDeviceList(directory);
  requireRemovableDevice(point);
  const removedIds = new Set([id]);
  const next: Directory = {
    ...directory,
    revision: crypto.randomUUID(),
    points: directory.points
      .filter(point => point.id !== id)
      .map(point => stripSwitchTargets(point, removedIds)),
  };
  validate(next);
  return next;
}

function requireRemovableRoom(room: Room) {
  if (!exactKeys(room, ['id', 'floorId', 'name'])) {
    throw new Error('This version cannot safely delete ' + room.name + '. Open a version that supports it.');
  }
}

export function previewDeleteRoom(directory: Directory, roomId: string) {
  const room = directory.rooms.find(record => record.id === roomId);
  if (!room) throw new Error('Room not found.');
  const floor = directory.floors.find(record => record.id === room.floorId);
  if (!floor) throw new Error('Floor not found.');
  const points = directory.points.filter(point => point.roomId === roomId).sort(byName);
  const hasSketchRect = Boolean(floor.sketch?.rooms.some(rect => rect.roomId === roomId));
  const blocksPanel = directory.panelSettings?.roomId === roomId;
  return { room, floor, points, hasSketchRect, blocksPanel };
}

export function deleteRoom(directory: Directory, roomId: string): Directory {
  const { room, floor, points, hasSketchRect, blocksPanel } = previewDeleteRoom(directory, roomId);
  if (blocksPanel) {
    throw new Error('The main panel is assigned to this room. Unassign or move the main panel before deleting this room.');
  }
  if (!indexedArrayOnly(directory.rooms)) {
    throw new Error('This workspace contains room data this version cannot safely edit. Open a version that supports it.');
  }
  requireRemovableRoom(room);
  if (points.length) requireDeviceList(directory);
  if (hasSketchRect) {
    if (!indexedArrayOnly(directory.floors)) {
      throw new Error('This workspace contains floor data this version cannot safely edit. Open a version that supports it.');
    }
    validateRoomSketch(floor.sketch);
  }
  const next: Directory = {
    ...directory,
    revision: crypto.randomUUID(),
    rooms: directory.rooms.filter(record => record.id !== roomId),
    points: points.length
      ? directory.points.map(point => point.roomId === roomId ? { ...point, roomId: null } : point)
      : directory.points,
    floors: hasSketchRect
      ? directory.floors.map(item => item.id === floor.id && item.sketch
        ? { ...item, sketch: { ...item.sketch, rooms: item.sketch.rooms.filter(rect => rect.roomId !== roomId) } }
        : item)
      : directory.floors,
  };
  validate(next);
  return next;
}

export function previewDeleteFloor(directory: Directory, floorId: string) {
  const floor = directory.floors.find(record => record.id === floorId);
  if (!floor) throw new Error('Floor not found.');
  const onlyFloor = directory.floors.length <= 1;
  const rooms = directory.rooms.filter(room => room.floorId === floorId).sort(byName);
  const points = directory.points.filter(point => point.floorId === floorId).sort(byName);
  const panelRoom = rooms.find(room => room.id === directory.panelSettings?.roomId) ?? null;
  const removedPointIds = new Set(points.map(point => point.id));
  const affectedSwitches = directory.points
    .filter(point => point.floorId !== floorId && point.switchDetails?.targets.some(targetId => removedPointIds.has(targetId)))
    .sort(byName);
  return {
    floor,
    onlyFloor,
    panelRoom,
    rooms,
    points,
    affectedSwitches,
    hasPlan: Boolean(floor.plan),
    hasSketch: Boolean(floor.sketch),
  };
}

export function deleteFloor(directory: Directory, floorId: string): Directory {
  const { floor, onlyFloor, panelRoom, rooms, points, hasPlan, hasSketch } = previewDeleteFloor(directory, floorId);
  if (onlyFloor) throw new Error('Keep at least one floor in the directory.');
  if (panelRoom) {
    throw new Error('The main panel is assigned to ' + panelRoom.name + ' on this floor. Unassign or move the main panel before deleting this floor.');
  }
  if (!indexedArrayOnly(directory.floors)) {
    throw new Error('This workspace contains floor data this version cannot safely edit. Open a version that supports it.');
  }
  if (hasPlan && !exactKeys(floor.plan, ['width', 'height', 'blob'])) {
    throw new Error('This workspace contains floor-plan data this version cannot safely edit. Open a version that supports it.');
  }
  if (hasSketch) validateRoomSketch(floor.sketch);
  if (rooms.length && !indexedArrayOnly(directory.rooms)) {
    throw new Error('This workspace contains room data this version cannot safely edit. Open a version that supports it.');
  }
  if (points.length) requireDeviceList(directory);
  const { level: _level, plan: _plan, sketch: _sketch, ...record } = floor;
  if (!exactKeys(record, ['id', 'name'])) {
    throw new Error('This version cannot safely delete ' + floor.name + '. Open a version that supports it.');
  }
  // Deleting a floor also discards every room and device on it.
  rooms.forEach(requireRemovableRoom);
  points.forEach(requireRemovableDevice);
  const removedPointIds = new Set(points.map(point => point.id));
  const next: Directory = {
    ...directory,
    revision: crypto.randomUUID(),
    floors: directory.floors.filter(record => record.id !== floorId),
    rooms: rooms.length ? directory.rooms.filter(room => room.floorId !== floorId) : directory.rooms,
    points: points.length
      ? directory.points
        .filter(point => point.floorId !== floorId)
        .map(point => stripSwitchTargets(point, removedPointIds))
      : directory.points,
  };
  validate(next);
  return next;
}

export function previewRemoveFloorPlan(directory: Directory, floorId: string) {
  const floor = directory.floors.find(record => record.id === floorId);
  if (!floor?.plan) throw new Error('Choose a floor with a floor-plan image.');
  const placedPoints = directory.points
    .filter(point => point.floorId === floorId && point.placement)
    .sort(byName);
  const panelPlaced = Boolean(directory.panelSettings?.placement && panelRoom(directory)?.floorId === floorId);
  return { floor, placedPoints, panelPlaced };
}
