import { decodeBackup, hasNonDirectoryData, type Backup } from './backup.js';
import { hasPanelPositions, panelSlotLimit, validPanelSettings, validPhysicalSlots, validRecordedEmptySlots } from './panel-positions.js';
import { exactKeys, indexedArrayOnly } from './record-shape.js';
import { validate, type Directory, type Floor } from './model.js';
import { validateRoomSketch } from './room-sketch.js';
import { checkPlanDimensions, inspectPlanHeader, maxPlanStoredBytes, validateFloorPlan, type FloorPlan, type PlanMime } from './plan-format.js';

const workspaceFormat = 'breaker-guru-workspace';
const workspaceVersion = 5;
const sketchBackupVersion = 3;
const panelBackupVersion = 4;
const workspaceVersions = [1, 2, sketchBackupVersion, panelBackupVersion, workspaceVersion] as const;
type WorkspaceVersion = typeof workspaceVersions[number];
const workspaceRecordKeys = ['floors', 'rooms', 'breakers', 'points'];
const mib = 1024 * 1024;
export const maxWorkspaceBackupBytes = 32 * mib;
const maxImageTotal = 24 * mib;
type SerializedPlan = { type: PlanMime; width: number; height: number; bytes: number; data: string };
type SerializedFloor = Omit<Floor, 'plan'> & { plan?: SerializedPlan };
type Records = Pick<Directory, 'rooms' | 'breakers' | 'points' | 'recordedEmptySlots' | 'panelSettings'> & { floors: SerializedFloor[] };
type FileBackup = { format: typeof workspaceFormat; version: WorkspaceVersion; records: Records };

type WorkspaceBackup = { kind: 'workspace'; version: WorkspaceVersion; directory: Directory };
export type PortableBackup = { kind: 'directory'; backup: Backup } | WorkspaceBackup;

export class UnsupportedWorkspaceData extends Error {
  constructor() { super('This workspace contains data this version cannot safely handle. Open a version that supports it.'); }
}

export class OlderWorkspaceBackupError extends Error {
  constructor(data: 'recorded panel positions' | 'room sketches' | 'main panel settings' | 'room sketch scales') {
    super('Restore is blocked because this older workspace backup cannot replace ' + data + '. Use a current full backup.');
  }
}

function hasUnsupportedFloor(floor: Floor) {
  if (floor.plan && !exactKeys(floor.plan, ['width', 'height', 'blob'])) return true;
  if (Object.hasOwn(floor, 'sketch')) {
    try { validateRoomSketch(floor.sketch); }
    catch { return true; }
  }
  return false;
}

export function hasUnsupportedWorkspaceData(directory: Directory): boolean {
  const { floors, rooms, breakers, points, recordedEmptySlots, panelSettings, ...base } = directory;
  if (Object.hasOwn(directory, 'panelSettings') && !validPanelSettings(panelSettings)) return true;
  const limit = panelSlotLimit(directory);
  if (![floors, rooms, breakers, points].every(indexedArrayOnly) ||
      (Object.hasOwn(directory, 'recordedEmptySlots') && !validRecordedEmptySlots(recordedEmptySlots, limit)) ||
      floors.some(hasUnsupportedFloor) ||
      breakers.some(breaker => !indexedArrayOnly(breaker.positions) ||
        (Object.hasOwn(breaker, 'physicalSlots') && !validPhysicalSlots(breaker.physicalSlots, limit))) ||
      points.some(point =>
        (point.placement && !exactKeys(point.placement, ['x', 'y'])) ||
        (point.switchDetails && (!exactKeys(point.switchDetails, ['role', 'style', 'targets']) ||
          !indexedArrayOnly(point.switchDetails.targets))))) return true;

  // Reuse the strict legacy directory allowlist after peeling off every
  // supported full-format addition. Unknown fields must never be discarded.
  return hasNonDirectoryData({
    ...base,
    rooms,
    floors: floors.map(({ plan: _plan, sketch: _sketch, ...floor }) => floor),
    breakers: breakers.map(({ physicalSlots: _positions, ...breaker }) => breaker),
    points: points.map(({ placement: _placement, switchDetails: _controls, ...point }) => point),
  });
}

export function requireFullSupport(directory: Directory) {
  if (hasUnsupportedWorkspaceData(directory)) throw new UnsupportedWorkspaceData();
}

function checkFileBytes(text: string) {
  if (text.length > maxWorkspaceBackupBytes || new TextEncoder().encode(text).byteLength > maxWorkspaceBackupBytes) {
    throw new Error('Workspace backups must be 32 MiB or smaller.');
  }
}

function toBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x4000) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x4000)));
  }
  return btoa(chunks.join(''));
}

function imageToken(plan: unknown): asserts plan is SerializedPlan {
  if (!exactKeys(plan, ['type', 'width', 'height', 'bytes', 'data'])) throw new Error('Invalid image fields.');
  const { type, width, height, bytes, data } = plan as SerializedPlan;
  if (type !== 'image/png' && type !== 'image/jpeg') throw new Error('Backups support only PNG and JPEG floor plans.');
  checkPlanDimensions(width, height);
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > maxPlanStoredBytes ||
      typeof data !== 'string' || data.length !== Math.ceil(bytes / 3) * 4) {
    throw new Error('A floor-plan image has an invalid encoded size.');
  }
}

function bytesFromImage(image: SerializedPlan): Uint8Array<ArrayBuffer> {
  let contents: string;
  try {
    if (/[^A-Za-z0-9+/=]/.test(image.data)) throw new Error();
    contents = atob(image.data);
  } catch {
    throw new Error('A floor-plan image has invalid encoding.');
  }
  if (contents.length !== image.bytes) throw new Error('A floor-plan image does not match its declared size.');
  const bytes = new Uint8Array(contents.length);
  for (let index = 0; index < contents.length; index++) bytes[index] = contents.charCodeAt(index);
  return bytes;
}

export async function exportWorkspace(directory: Directory): Promise<string> {
  validate(directory);
  requireFullSupport(directory);
  const imageBytes = directory.floors.reduce((sum, floor) => sum + (floor.plan?.blob.size ?? 0), 0);
  if (imageBytes > maxImageTotal) throw new Error('Floor-plan images in one backup must total at most 24 MiB.');
  const floors: SerializedFloor[] = [];
  for (const { plan, ...floor } of directory.floors) {
    if (!plan) { floors.push(floor); continue; }
    const bytes = new Uint8Array(await plan.blob.arrayBuffer());
    floors.push({ ...floor, plan: {
      type: plan.blob.type as PlanMime, width: plan.width, height: plan.height,
      bytes: bytes.byteLength, data: toBase64(bytes),
    } });
  }
  const wire: FileBackup = {
    format: workspaceFormat, version: workspaceVersion,
    records: {
      floors, rooms: directory.rooms, breakers: directory.breakers, points: directory.points,
      ...(directory.recordedEmptySlots ? { recordedEmptySlots: directory.recordedEmptySlots } : {}),
      ...(directory.panelSettings ? { panelSettings: directory.panelSettings } : {}),
    },
  };
  const text = JSON.stringify(wire);
  checkFileBytes(text);
  return text;
}

export async function decodePortableBackup(
  text: string, normalizeImage: (blob: Blob) => Promise<FloorPlan>,
): Promise<PortableBackup> {
  checkFileBytes(text);
  let data: unknown;
  try { data = JSON.parse(text); }
  catch { throw new Error('This file is not valid backup JSON.'); }
  if (!data || typeof data !== 'object' || !('format' in data) || data.format !== workspaceFormat) {
    return { kind: 'directory', backup: decodeBackup(text) };
  }
  if (!exactKeys(data, ['format', 'version', 'records']) || !('version' in data) ||
      !workspaceVersions.some(version => version === data.version)) {
    throw new Error('This workspace backup version or format is unsupported.');
  }
  const { version, records } = data as FileBackup;
  const recordKeys = [...workspaceRecordKeys];
  if (records && version >= 2 && Object.hasOwn(records, 'recordedEmptySlots')) recordKeys.push('recordedEmptySlots');
  if (records && version >= panelBackupVersion && Object.hasOwn(records, 'panelSettings')) recordKeys.push('panelSettings');
  if (!exactKeys(records, recordKeys) || !Array.isArray(records.floors) || !Array.isArray(records.breakers) ||
      (version === 1 && records.breakers.some(breaker => breaker && Object.hasOwn(breaker, 'physicalSlots')))) {
    throw new Error('Invalid workspace backup records.');
  }

  let declaredBytes = 0;
  // Check the complete byte budget up front, before allocating decoded images.
  for (const floor of records.floors) {
    if (!floor || typeof floor !== 'object' || Array.isArray(floor)) throw new Error('Invalid floor record.');
    if (Object.hasOwn(floor, 'sketch')) {
      if (version < sketchBackupVersion || Object.hasOwn(floor, 'plan')) throw new Error('Invalid room sketch in this backup.');
      validateRoomSketch(floor.sketch);
      // Room dimensions are only valid beside a scale, so this covers both.
      if (version < workspaceVersion && floor.sketch.scale) throw new Error('Invalid room sketch in this backup.');
    }
    if (Object.hasOwn(floor, 'plan')) {
      imageToken(floor.plan);
      declaredBytes += floor.plan.bytes;
      if (declaredBytes > maxImageTotal) throw new Error('Floor-plan images in one backup must total at most 24 MiB.');
    }
  }
  const floors: Floor[] = [];
  let normalizedBytes = 0;
  for (const { plan, ...floor } of records.floors) {
    if (!plan) { floors.push(floor); continue; }
    const bytes = bytesFromImage(plan);
    const header = inspectPlanHeader(bytes, maxPlanStoredBytes);
    if (header.type !== plan.type || header.width !== plan.width || header.height !== plan.height) {
      throw new Error('A floor-plan image does not match its declared type or dimensions.');
    }
    let safe: FloorPlan;
    try { safe = await normalizeImage(new Blob([bytes], { type: plan.type })); }
    catch { throw new Error('A floor-plan image could not be decoded and safely normalized.'); }
    validateFloorPlan(safe);
    if (safe.blob.type !== plan.type || safe.width !== plan.width || safe.height !== plan.height) {
      throw new Error('A floor-plan image orientation or dimensions did not match after decoding.');
    }
    normalizedBytes += safe.blob.size;
    if (normalizedBytes > maxImageTotal) throw new Error('Restored floor-plan images exceed the workspace backup size limit.');
    floors.push({ ...floor, plan: safe });
  }

  const directory: Directory = { schemaVersion: 2, revision: null, ...records, floors };
  try { validate(directory); requireFullSupport(directory); }
  catch { throw new Error('The workspace backup contains invalid records, references, or unsupported fields.'); }
  return { kind: 'workspace', version, directory };
}

export function workspaceRestoreBlocker(current: Directory, backup: WorkspaceBackup): Error | null {
  if (hasUnsupportedWorkspaceData(current)) return new UnsupportedWorkspaceData();
  if (backup.version < workspaceVersion && current.floors.some(floor => floor.sketch?.scale)) {
    return new OlderWorkspaceBackupError('room sketch scales');
  }
  if (backup.version < panelBackupVersion && Object.hasOwn(current, 'panelSettings')) {
    return new OlderWorkspaceBackupError('main panel settings');
  }
  if (backup.version < sketchBackupVersion && current.floors.some(floor => floor.sketch)) {
    return new OlderWorkspaceBackupError('room sketches');
  }
  return backup.version === 1 && hasPanelPositions(current) ? new OlderWorkspaceBackupError('recorded panel positions') : null;
}

export function replacementFromWorkspace(current: Directory, backup: WorkspaceBackup): Directory {
  const blocker = workspaceRestoreBlocker(current, backup);
  if (blocker) throw blocker;
  const { directory } = backup;
  validate(directory);
  requireFullSupport(directory);
  return { ...directory, revision: crypto.randomUUID() };
}
