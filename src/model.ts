import { clearPanelPinOn, panelRoom, validatePanelPositions, validPanelSettings, type PanelSettings, type PhysicalSlots } from './panel-positions.js';
import { validPlacement, type Placement } from './placement.js';
import { validateFloorPlan, type FloorPlan } from './plan-format.js';
import { exactKeys, indexedArrayOnly } from './record-shape.js';
import { blankSketch, validateRoomSketch, type RoomSketch } from './room-sketch.js';

export const mainPanel = { id: 'main', name: 'Main panel' };
export const groundFloor = { id: 'ground', name: 'Ground floor' };
export const deviceKinds = ['Outlet', 'Light', 'Switch', 'Hardwired equipment', 'Other'] as const;

export type DeviceKind = typeof deviceKinds[number];
export const wiringRoles = ['Single-pole', '3-way', '4-way', 'Other'] as const;
export const controlStyles = ['Toggle', 'Rocker', 'Dimmer', 'Smart', 'Other'] as const;
export const canBeControlled = (kind: DeviceKind) =>
  kind === 'Light' || kind === 'Outlet' || kind === 'Hardwired equipment';
export type SwitchDetails = {
  role: typeof wiringRoles[number] | null;
  style: typeof controlStyles[number] | null;
  targets: string[];
};
export type Confidence = 'inferred' | 'verified';
/** `level` orders floors vertically. It is stored only when it is not 0, the ground level. */
export type Floor = { id: string; name: string; level?: number; plan?: FloorPlan; sketch?: RoomSketch };
export const maxFloorLevel = 99;
export const validFloorLevel = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Math.abs(value as number) <= maxFloorLevel;
export const floorLevel = (floor: Pick<Floor, 'level'>) => floor.level ?? 0;
export const floorSurface = (floor: Floor | undefined) => floor?.plan ?? floor?.sketch;
export type Room = { id: string; floorId: string; name: string };
export type Breaker = {
  id: string;
  panelId: string;
  positions: string[];
  physicalSlots?: PhysicalSlots;
  name: string;
  panelLabel: string | null;
  amps: number | null;
  poles: number | null;
};
export type Point = {
  id: string;
  floorId: string;
  roomId: string | null;
  name: string;
  kind: DeviceKind;
  placement?: Placement;
  switchDetails?: SwitchDetails;
  assignment: { breakerId: string; confidence: Confidence; evidence: string | null } | null;
};

export type Directory = {
  schemaVersion: 2;
  revision: string | null;
  floors: Floor[];
  rooms: Room[];
  breakers: Breaker[];
  recordedEmptySlots?: number[];
  panelSettings?: PanelSettings;
  points: Point[];
};

export const emptyDirectory = (): Directory => ({
  schemaVersion: 2, revision: null, floors: [{ ...groundFloor }], rooms: [], breakers: [], points: [],
});

function validText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= limit && value === value.trim();
}
function optionalText(value: unknown, limit: number): boolean {
  return value === null || validText(value, limit);
}

export function validate(value: unknown): asserts value is Directory {
  if (!value || typeof value !== 'object') throw new Error('Invalid directory.');
  const data = value as Directory;
  if (data.schemaVersion !== 2 || !optionalText(data.revision, 64) ||
      !Array.isArray(data.floors) || data.floors.length === 0 ||
      !Array.isArray(data.rooms) || !Array.isArray(data.breakers) || !Array.isArray(data.points)) {
    throw new Error('Invalid directory.');
  }
  const ids = new Set<string>();
  for (const record of [...data.floors, ...data.rooms, ...data.breakers, ...data.points]) {
    if (!record || !validText(record.id, 64) || ids.has(record.id)) {
      throw new Error('Invalid or duplicate ID.');
    }
    if (!validText(record.name, 80)) throw new Error('Enter a name.');
    ids.add(record.id);
  }
  for (const floor of data.floors) {
    if (Object.hasOwn(floor, 'level') && !validFloorLevel(floor.level)) {
      throw new Error('Enter a whole number from -' + maxFloorLevel + ' to ' + maxFloorLevel + ' for the floor level.');
    }
    if (Object.hasOwn(floor, 'plan')) validateFloorPlan(floor.plan);
    if (Object.hasOwn(floor, 'sketch')) {
      validateRoomSketch(floor.sketch);
      if (floor.plan) throw new Error('A floor cannot use a sketch and an image at the same time.');
    }
  }
  const floorIds = new Set(data.floors.map(floor => floor.id));
  const plans = new Set(data.floors.filter(floorSurface).map(floor => floor.id));
  const roomById = new Map(data.rooms.map(room => [room.id, room]));
  const pointById = new Map(data.points.map(point => [point.id, point]));
  const breakerIds = new Set(data.breakers.map(breaker => breaker.id));
  const positions = new Set<string>();
  for (const breaker of data.breakers) {
    if (breaker.panelId !== mainPanel.id) throw new Error('Unknown panel.');
    if (!Array.isArray(breaker.positions) || !breaker.positions.length ||
        !breaker.positions.every(position => validText(position, 20))) {
      throw new Error('Enter at least one panel position, up to 20 characters per position.');
    }
    for (const position of breaker.positions) {
      const key = position.toLowerCase();
      if (positions.has(key)) throw new Error('That position is already in use.');
      positions.add(key);
    }
    if (!optionalText(breaker.panelLabel, 80)) throw new Error('Invalid panel label.');
    if (breaker.amps !== null && (!Number.isFinite(breaker.amps) || breaker.amps <= 0)) {
      throw new Error('Enter a positive rating or leave it blank.');
    }
    if (breaker.poles !== null && (!Number.isSafeInteger(breaker.poles) || breaker.poles <= 0)) {
      throw new Error('Enter a positive whole number of poles or leave it blank.');
    }
  }
  if (Object.hasOwn(data, 'panelSettings')) {
    if (!validPanelSettings(data.panelSettings)) throw new Error('Invalid main panel settings.');
    const roomId = data.panelSettings.roomId;
    if (roomId !== null && !roomById.has(roomId)) {
      throw new Error('The main panel must refer to an existing room. Unassign the panel before removing its room.');
    }
    if (data.panelSettings.placement && !plans.has(roomById.get(roomId!)!.floorId)) {
      throw new Error('The panel pin must be within the floor plan or sketch of its assigned room.');
    }
  }
  validatePanelPositions(data);
  for (const room of data.rooms) if (!floorIds.has(room.floorId)) throw new Error('Unknown floor.');
  for (const floor of data.floors) {
    if (floor.sketch?.rooms.some(rect => roomById.get(rect.roomId)?.floorId !== floor.id)) {
      throw new Error('A sketch rectangle must refer to a directory room on the same floor.');
    }
  }
  for (const point of data.points) {
    if (!floorIds.has(point.floorId)) throw new Error('Unknown floor.');
    if (point.roomId !== null && roomById.get(point.roomId)?.floorId !== point.floorId) {
      throw new Error('Select a room on the same floor.');
    }
    if (!deviceKinds.includes(point.kind)) throw new Error('Unknown device type.');
    if (Object.hasOwn(point, 'placement') && (!plans.has(point.floorId) || !validPlacement(point.placement))) {
      throw new Error('Device placement must be within its floor plan or sketch.');
    }
    if (Object.hasOwn(point, 'switchDetails')) {
      const details = point.switchDetails;
      if (point.kind !== 'Switch' || !details ||
          (details.role !== null && !wiringRoles.includes(details.role)) ||
          (details.style !== null && !controlStyles.includes(details.style)) ||
          !Array.isArray(details.targets) || new Set(details.targets).size !== details.targets.length) {
        throw new Error('Invalid switch controls or duplicate links.');
      }
      for (const targetId of details.targets) {
        const target = pointById.get(targetId);
        if (!target || !canBeControlled(target.kind)) {
          throw new Error('Switch links must point to existing lights, outlets, or hardwired equipment. Remove an existing control link before changing a device to another type.');
        }
      }
    }
    if (point.assignment !== null) {
      if (!point.assignment || !breakerIds.has(point.assignment.breakerId)) throw new Error('Unknown breaker.');
      if (!['inferred', 'verified'].includes(point.assignment.confidence) ||
          !optionalText(point.assignment.evidence, 240)) throw new Error('Invalid assignment evidence.');
    }
  }
}

type LegacySnapshot = {
  revision: string | null;
  breakers: { id: string; panelId: string; name: string; position: string; amps: number | null }[];
  outlets: { id: string; floorId: string; name: string; breakerId: string | null }[];
};
export function migrateLegacy(value: unknown): Directory {
  if (!value || typeof value !== 'object' || 'schemaVersion' in value) throw new Error('Invalid legacy directory.');
  const old = value as LegacySnapshot;
  if (!Array.isArray(old.breakers) || !Array.isArray(old.outlets)) throw new Error('Invalid legacy directory.');
  const directory: Directory = {
    ...emptyDirectory(),
    revision: old.revision,
    breakers: old.breakers.map(({ id, panelId, name, position, amps }) =>
      ({ id, panelId, name, positions: [position], amps, poles: null, panelLabel: null })),
    points: old.outlets.map(({ id, floorId, name, breakerId }) => ({
      id, floorId, name, kind: 'Outlet', roomId: null,
      assignment: breakerId === null ? null : { breakerId, confidence: 'inferred', evidence: null },
    })),
  };
  validate(directory);
  return directory;
}

type EditBase = { id?: string; name: string };
export type Edit = EditBase & (
  | { type: 'floor'; level?: number }
  | { type: 'room'; floorId: string }
  | { type: 'breaker'; positions: string[]; amps: number | null; poles: number | null; panelLabel: string }
  | { type: 'point'; floorId: string; roomId: string | null; kind: DeviceKind; breakerId: string | null;
      confidence: Confidence; evidence: string }
);

export function requireDeviceList(directory: Directory) {
  if (!indexedArrayOnly(directory.points)) {
    throw new Error('This workspace contains device data this version cannot safely edit. Open a version that supports it.');
  }
}

export function applyEdit(directory: Directory, edit: Edit): Directory {
  const id = edit.id ?? crypto.randomUUID();
  const name = edit.name.trim();
  const next = { ...directory, revision: crypto.randomUUID() };

  switch (edit.type) {
    case 'floor': {
      const { level: previous, ...existing } = directory.floors.find(floor => floor.id === edit.id) ?? {};
      const level = edit.level ?? previous ?? 0;
      next.floors = replace(directory.floors, edit.id, { ...existing, id, name, ...(level === 0 ? {} : { level }) });
      break;
    }
    case 'room': {
      const existing = directory.rooms.find(room => room.id === edit.id);
      if (existing && existing.floorId !== edit.floorId) throw new Error('A room cannot change floors.');
      next.rooms = replace(directory.rooms, edit.id, { ...existing, id, name, floorId: edit.floorId });
      break;
    }
    case 'breaker': {
      const existing = directory.breakers.find(breaker => breaker.id === edit.id);
      if (existing && !indexedArrayOnly(existing.positions)) {
        throw new Error('This version cannot safely edit these breaker positions. Open a version that supports them.');
      }
      next.breakers = replace(directory.breakers, edit.id, {
        ...existing, id, name, panelId: mainPanel.id, positions: edit.positions.map(position => position.trim()),
        amps: edit.amps, poles: edit.poles, panelLabel: edit.panelLabel.trim() || null,
      });
      break;
    }
    case 'point': {
      const previous = directory.points.find(point => point.id === edit.id);
      const unchanged = previous?.assignment?.breakerId === edit.breakerId;
      if (previous?.switchDetails && edit.kind !== 'Switch') {
        throw new Error('Clear its switch role, style, and controlled devices before changing its device type.');
      }
      if (previous?.assignment && !exactKeys(previous.assignment, ['breakerId', 'confidence', 'evidence'])) {
        throw new Error('This version cannot safely edit this device assignment. Open a version that supports it.');
      }
      const { placement, ...fields } = previous ?? {};
      if (placement && previous?.floorId !== edit.floorId && !exactKeys(placement, ['x', 'y'])) {
        throw new Error('This version cannot safely remove this pin. Open a version that supports it.');
      }
      next.points = replace(directory.points, edit.id, {
        ...fields,
        id, name, floorId: edit.floorId, roomId: edit.roomId, kind: edit.kind,
        ...(previous?.floorId === edit.floorId && placement ? { placement } : {}),
        assignment: edit.breakerId === null ? null : {
          breakerId: edit.breakerId,
          confidence: unchanged ? edit.confidence : 'inferred',
          evidence: unchanged ? edit.evidence.trim() || null : null,
        },
      });
      break;
    }
  }
  validate(next);
  return next;
}

/** Adds a room and saves the device in it as one edit, so neither is recorded without the other. */
export function applyPointInNewRoom(
  directory: Directory, edit: Extract<Edit, { type: 'point' }>, roomName: string,
): Directory {
  if (!roomName.trim()) throw new Error('Enter a name for the new room.');
  const withRoom = applyEdit(directory, { type: 'room', name: roomName, floorId: edit.floorId });
  return applyEdit(withRoom, { ...edit, roomId: withRoom.rooms.at(-1)!.id });
}

export type ReplacementPolicy = 'keep' | 'clear';

export function setFloorPlan(
  directory: Directory, floorId: string, plan: FloorPlan, policy: ReplacementPolicy | null,
): Directory {
  const floor = directory.floors.find(record => record.id === floorId);
  if (!floor) throw new Error('Choose an existing floor.');
  if (floor.sketch) throw new Error('Choose a floor without a room sketch for this image.');
  if (floor.plan && policy !== 'keep' && policy !== 'clear') {
    throw new Error('Choose how to handle placements for a replacement.');
  }
  if (floor.plan && !exactKeys(floor.plan, ['width', 'height', 'blob'])) {
    throw new Error('This version cannot safely replace this floor plan. Open a version that supports it.');
  }
  if (policy === 'clear' && (!indexedArrayOnly(directory.points) || directory.points.some(point =>
    point.floorId === floorId && point.placement && !exactKeys(point.placement, ['x', 'y'])))) {
    throw new Error('This version cannot safely clear these pins. Open a version that supports them.');
  }
  const next: Directory = {
    ...(policy === 'clear' ? clearPanelPinOn(directory, floorId) : directory), revision: crypto.randomUUID(),
    floors: replace(directory.floors, floorId, { ...floor, plan }),
    points: policy === 'clear' ? directory.points.map(point => {
      if (point.floorId !== floorId || !point.placement) return point;
      const { placement: _removed, ...kept } = point;
      return kept;
    }) : directory.points,
  };
  validate(next);
  return next;
}

export function removeFloorPlan(directory: Directory, floorId: string): Directory {
  const floor = directory.floors.find(record => record.id === floorId);
  if (!floor?.plan) throw new Error('Choose a floor with a floor-plan image.');
  if (!indexedArrayOnly(directory.floors) || !exactKeys(floor.plan, ['width', 'height', 'blob'])) {
    throw new Error('This workspace contains floor-plan data this version cannot safely edit. Open a version that supports it.');
  }
  const placed = directory.points.filter(point => point.floorId === floorId && point.placement);
  if (placed.length) {
    if (!indexedArrayOnly(directory.points) || placed.some(point => !exactKeys(point.placement, ['x', 'y']))) {
      throw new Error('This workspace contains pin data this version cannot safely edit. Open a version that supports it.');
    }
  }
  const { plan: _removed, ...withoutPlan } = floor;
  const next: Directory = {
    ...clearPanelPinOn(directory, floorId),
    revision: crypto.randomUUID(),
    floors: replace(directory.floors, floorId, withoutPlan),
    points: placed.length ? directory.points.map(point => {
      if (point.floorId !== floorId || !point.placement) return point;
      const { placement: _pin, ...kept } = point;
      return kept;
    }) : directory.points,
  };
  validate(next);
  return next;
}

/** Whether a floor has a device pin or the panel pin. */
export const hasPins = (directory: Directory, floorId: string) =>
  directory.points.some(point => point.floorId === floorId && point.placement) ||
  Boolean(directory.panelSettings?.placement && panelRoom(directory)?.floorId === floorId);

export function setBlankSketch(directory: Directory, floorId: string, create: boolean): Directory {
  const floor = directory.floors.find(record => record.id === floorId);
  if (!floor) throw new Error('Choose an existing floor.');
  if (!indexedArrayOnly(directory.floors)) {
    throw new Error('This workspace contains floor data this version cannot safely edit. Open a version that supports it.');
  }
  const { sketch, ...withoutSketch } = floor;
  if (create && (floor.plan || sketch)) throw new Error('Choose a blank floor for a new room sketch.');
  if (!create && (!sketch || sketch.rooms.length || hasPins(directory, floorId))) {
    throw new Error('Only an empty sketch without rooms or pins can be removed.');
  }
  const next = {
    ...directory, revision: crypto.randomUUID(),
    floors: replace(directory.floors, floorId, create ? { ...withoutSketch, sketch: blankSketch() } : withoutSketch),
  };
  validate(next);
  return next;
}

export function setPlacement(directory: Directory, id: string, placement: Placement): Directory {
  const point = directory.points.find(item => item.id === id);
  if (!point || !directory.floors.some(item => item.id === point.floorId && floorSurface(item)) ||
      !validPlacement(placement)) {
    throw new Error('Choose a valid device location on a floor that has a plan.');
  }
  // Mapping the point array or replacing an annotated placement could drop
  // fields that survive IndexedDB structured cloning but are not understood.
  if (!indexedArrayOnly(directory.points) || (point.placement && !exactKeys(point.placement, ['x', 'y']))) {
    throw new Error('This workspace contains pin data this version cannot safely edit. Open a version that supports it.');
  }
  const next = {
    ...directory, revision: crypto.randomUUID(),
    points: replace(directory.points, id, { ...point, placement: { x: placement.x, y: placement.y } }),
  };
  validate(next);
  return next;
}

export function clearPlacement(directory: Directory, id: string): Directory {
  const point = directory.points.find(item => item.id === id);
  if (!point?.placement) throw new Error('Choose a placed device on a floor plan or sketch.');
  if (!indexedArrayOnly(directory.points) || !exactKeys(point.placement, ['x', 'y'])) {
    throw new Error('This workspace contains pin data this version cannot safely edit. Open a version that supports it.');
  }
  const { placement: _removed, ...kept } = point;
  const next = {
    ...directory,
    revision: crypto.randomUUID(),
    points: replace(directory.points, id, kept),
  };
  validate(next);
  return next;
}

function replace<T extends { id: string }>(rows: T[], id: string | undefined, record: T): T[] {
  // Both spread and map discard named array properties preserved by IndexedDB.
  if (!indexedArrayOnly(rows)) {
    throw new Error('This version cannot safely edit this list. Open a version that supports it.');
  }
  if (id === undefined) return [...rows, record];
  if (!rows.some(row => row.id === id)) throw new Error('Record not found.');
  return rows.map(row => row.id === id ? record : row);
}
