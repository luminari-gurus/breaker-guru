import { validateFloorPlan, type FloorPlan } from './plan-format.js';

export const mainPanel = { id: 'main', name: 'Main panel' };
export const groundFloor = { id: 'ground', name: 'Ground floor' };
export const deviceKinds = ['Outlet', 'Light', 'Switch', 'Hardwired equipment', 'Other'] as const;

export type DeviceKind = typeof deviceKinds[number];
export type Confidence = 'inferred' | 'verified';
export type Floor = { id: string; name: string; plan?: FloorPlan };
export type Room = { id: string; floorId: string; name: string };
export type Breaker = {
  id: string;
  panelId: string;
  positions: string[];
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
  assignment: { breakerId: string; confidence: Confidence; evidence: string | null } | null;
};

export type Directory = {
  schemaVersion: 2;
  revision: string | null;
  floors: Floor[];
  rooms: Room[];
  breakers: Breaker[];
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
  for (const floor of data.floors) if (Object.hasOwn(floor, 'plan')) validateFloorPlan(floor.plan);
  const floorIds = new Set(data.floors.map(floor => floor.id));
  const roomById = new Map(data.rooms.map(room => [room.id, room]));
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
  for (const room of data.rooms) if (!floorIds.has(room.floorId)) throw new Error('Unknown floor.');
  for (const point of data.points) {
    if (!floorIds.has(point.floorId)) throw new Error('Unknown floor.');
    if (point.roomId !== null && roomById.get(point.roomId)?.floorId !== point.floorId) {
      throw new Error('Select a room on the same floor.');
    }
    if (!deviceKinds.includes(point.kind)) throw new Error('Unknown device type.');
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
  | { type: 'floor' }
  | { type: 'room'; floorId: string }
  | { type: 'breaker'; positions: string[]; amps: number | null; poles: number | null; panelLabel: string }
  | { type: 'point'; floorId: string; roomId: string | null; kind: DeviceKind; breakerId: string | null;
      confidence: Confidence; evidence: string }
);

export function applyEdit(directory: Directory, edit: Edit): Directory {
  const id = edit.id ?? crypto.randomUUID();
  const name = edit.name.trim();
  const next = { ...directory, revision: crypto.randomUUID() };

  switch (edit.type) {
    case 'floor': {
      const existing = directory.floors.find(floor => floor.id === edit.id);
      next.floors = replace(directory.floors, edit.id, { ...existing, id, name });
      break;
    }
    case 'room': {
      const existing = directory.rooms.find(room => room.id === edit.id);
      if (existing && existing.floorId !== edit.floorId) throw new Error('A room cannot change floors.');
      next.rooms = replace(directory.rooms, edit.id, { id, name, floorId: edit.floorId });
      break;
    }
    case 'breaker':
      next.breakers = replace(directory.breakers, edit.id, {
        id, name, panelId: mainPanel.id, positions: edit.positions.map(position => position.trim()),
        amps: edit.amps, poles: edit.poles, panelLabel: edit.panelLabel.trim() || null,
      });
      break;
    case 'point': {
      const previous = directory.points.find(point => point.id === edit.id);
      const unchanged = previous?.assignment?.breakerId === edit.breakerId;
      next.points = replace(directory.points, edit.id, {
        id, name, floorId: edit.floorId, roomId: edit.roomId, kind: edit.kind,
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

export type ReplacementPolicy = 'keep' | 'clear';

export function setFloorPlan(
  directory: Directory, floorId: string, plan: FloorPlan, policy: ReplacementPolicy | null,
): Directory {
  const floor = directory.floors.find(record => record.id === floorId);
  if (!floor) throw new Error('Choose an existing floor.');
  if (floor.plan && policy !== 'keep' && policy !== 'clear') {
    throw new Error('Choose how to handle placements for a replacement.');
  }
  // This slice has no placement data. When adding placements, implement both
  // choices here in the same saved snapshot, never by deleting device rows.
  // Until then refuse to replace a workspace containing newer placement data.
  if (directory.points.some(point => point.floorId === floorId && Object.hasOwn(point, 'placement'))) {
    throw new Error('This app version cannot safely update existing placements.');
  }
  const next: Directory = {
    ...directory, revision: crypto.randomUUID(),
    floors: replace(directory.floors, floorId, { ...floor, plan }),
  };
  validate(next);
  return next;
}

function replace<T extends { id: string }>(rows: T[], id: string | undefined, record: T): T[] {
  if (id === undefined) return [...rows, record];
  if (!rows.some(row => row.id === id)) throw new Error('Record not found.');
  return rows.map(row => row.id === id ? record : row);
}
