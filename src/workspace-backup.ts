import { decodeBackup, hasNonDirectoryData, type Backup } from './backup.js';
import { hasPanelPositions, panelSlotLimit, validPanelSettings, validPhysicalSlots, validRecordedEmptySlots } from './panel-positions.js';
import { exactKeys, indexedArrayOnly } from './record-shape.js';
import { validate, validFloorLevel, type Directory, type Floor } from './model.js';
import { validateRoomSketch } from './room-sketch.js';
import { checkPlanDimensions, inspectPlanHeader, maxPlanStoredBytes, validateFloorPlan, type FloorPlan, type PlanMime } from './plan-format.js';

const workspaceFormat = 'breaker-guru-workspace';
const workspaceVersion = 7;
const scaleBackupVersion = 6;
const panelPinBackupVersion = 5;
const panelBackupVersion = 4;
const sketchBackupVersion = 3;
const workspaceVersions = [1, 2, sketchBackupVersion, panelBackupVersion, panelPinBackupVersion, scaleBackupVersion, workspaceVersion] as const;
type WorkspaceVersion = typeof workspaceVersions[number];
const workspaceRecordKeys = ['floors', 'rooms', 'breakers', 'points'];
const mib = 1024 * 1024;
export const maxWorkspaceBackupBytes = 32 * mib;
export const maxWorkspaceImageBytes = 24 * mib;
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
  constructor(data: 'recorded panel positions' | 'room sketches' | 'main panel settings' | 'the panel pin' | 'room sketch scales' | 'floor levels') {
    super('Restore is blocked because this older workspace backup cannot replace ' + data + '. Use a current full backup.');
  }
}

function hasUnsupportedFloor(floor: Floor) {
  if (Object.hasOwn(floor, 'level') && !validFloorLevel(floor.level)) return true;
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
    floors: floors.map(({ level: _level, plan: _plan, sketch: _sketch, ...floor }) => floor),
    breakers: breakers.map(({ physicalSlots: _positions, ...breaker }) => breaker),
    points: points.map(({ placement: _placement, switchDetails: _controls, ...point }) => point),
  });
}

export function requireFullSupport(directory: Directory) {
  if (hasUnsupportedWorkspaceData(directory)) throw new UnsupportedWorkspaceData();
}

function backupTextBytes(text: string) {
  return Math.max(text.length, new TextEncoder().encode(text).byteLength);
}

function checkFileBytes(text: string) {
  if (backupTextBytes(text) > maxWorkspaceBackupBytes) {
    throw new Error('Workspace backups must be 32 MiB or smaller.');
  }
}

function workspaceImageBytes(directory: Directory) {
  return directory.floors.reduce((sum, floor) => sum + (floor.plan?.blob.size ?? 0), 0);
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
      typeof data !== 'string' || data.length !== encodedPlanChars(bytes)) {
    throw new Error('A floor-plan image has an invalid encoded size.');
  }
}

function encodedPlanChars(bytes: number) {
  return Math.ceil(bytes / 3) * 4;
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

async function serializeWorkspace(directory: Directory): Promise<string> {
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
  return JSON.stringify(wire);
}

export async function exportWorkspace(directory: Directory): Promise<string> {
  validate(directory);
  requireFullSupport(directory);
  const imageBytes = workspaceImageBytes(directory);
  if (imageBytes > maxWorkspaceImageBytes) throw new Error('Floor-plan images in one backup must total at most 24 MiB.');
  const text = await serializeWorkspace(directory);
  checkFileBytes(text);
  return text;
}

export type WorkspaceBackupProjection = {
  imageBytes: number;
  encodedBytes: number | null;
  exceedsImageLimit: boolean;
  exceedsFileLimit: boolean;
  canExport: boolean;
};

// Project the same aggregate and encoded-file checks used by exportWorkspace.
// Image totals over the aggregate limit skip encoding; otherwise the serialized
// backup, including base64 image data, is measured against the file limit.
export async function projectWorkspaceBackup(directory: Directory): Promise<WorkspaceBackupProjection> {
  validate(directory);
  requireFullSupport(directory);
  const imageBytes = workspaceImageBytes(directory);
  const exceedsImageLimit = imageBytes > maxWorkspaceImageBytes;
  if (exceedsImageLimit) {
    return { imageBytes, encodedBytes: null, exceedsImageLimit, exceedsFileLimit: false, canExport: false };
  }
  const text = await serializeWorkspace(directory);
  const encodedBytes = backupTextBytes(text);
  const exceedsFileLimit = encodedBytes > maxWorkspaceBackupBytes;
  return { imageBytes, encodedBytes, exceedsImageLimit, exceedsFileLimit, canExport: !exceedsFileLimit };
}

export function workspaceBackupCapacityWarning(projection: WorkspaceBackupProjection): string | null {
  if (projection.canExport) return null;
  const reason = projection.exceedsImageLimit
    ? 'Floor-plan images would total ' + formatBackupMiB(projection.imageBytes) +
      ', over the 24 MiB full-backup image limit.'
    : 'The encoded full backup would be ' + formatBackupMiB(projection.encodedBytes ?? 0) +
      ', over the 32 MiB file limit, because image encoding adds overhead beyond the stored image size.';
  return 'Saving this floor plan would leave this workspace unable to download a complete backup. ' +
    reason + ' Cancel to leave this floor and the rest of the workspace unchanged. ' +
    'A directory-only backup is not a complete workspace backup. ' +
    'To stay eligible, choose a smaller image or remove another floor\'s plan, then try again.';
}

function formatBackupMiB(bytes: number) {
  return (bytes / (1024 * 1024)).toFixed(2) + ' MiB (' + bytes + ' bytes)';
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
      (version === 1 && records.breakers.some(breaker => breaker && Object.hasOwn(breaker, 'physicalSlots'))) ||
      (version < panelPinBackupVersion && records.panelSettings && Object.hasOwn(records.panelSettings, 'placement'))) {
    throw new Error('Invalid workspace backup records.');
  }

  let declaredBytes = 0;
  // Check the complete byte budget up front, before allocating decoded images.
  for (const floor of records.floors) {
    if (!floor || typeof floor !== 'object' || Array.isArray(floor)) throw new Error('Invalid floor record.');
    if (version < workspaceVersion && Object.hasOwn(floor, 'level')) throw new Error('Invalid floor level in this backup.');
    if (Object.hasOwn(floor, 'sketch')) {
      if (version < sketchBackupVersion || Object.hasOwn(floor, 'plan')) throw new Error('Invalid room sketch in this backup.');
      validateRoomSketch(floor.sketch);
      // Room dimensions are only valid beside a scale, so this covers both.
      if (version < scaleBackupVersion && floor.sketch.scale) throw new Error('Invalid room sketch in this backup.');
    }
    if (Object.hasOwn(floor, 'plan')) {
      imageToken(floor.plan);
      declaredBytes += floor.plan.bytes;
      if (declaredBytes > maxWorkspaceImageBytes) throw new Error('Floor-plan images in one backup must total at most 24 MiB.');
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
    if (normalizedBytes > maxWorkspaceImageBytes) throw new Error('Restored floor-plan images exceed the workspace backup size limit.');
    floors.push({ ...floor, plan: safe });
  }

  const directory: Directory = { schemaVersion: 2, revision: null, ...records, floors };
  try { validate(directory); requireFullSupport(directory); }
  catch { throw new Error('The workspace backup contains invalid records, references, or unsupported fields.'); }
  return { kind: 'workspace', version, directory };
}

export function workspaceRestoreBlocker(current: Directory, backup: WorkspaceBackup): Error | null {
  if (hasUnsupportedWorkspaceData(current)) return new UnsupportedWorkspaceData();
  if (backup.version < scaleBackupVersion && current.floors.some(floor => floor.sketch?.scale)) {
    return new OlderWorkspaceBackupError('room sketch scales');
  }
  if (backup.version < panelBackupVersion && Object.hasOwn(current, 'panelSettings')) {
    return new OlderWorkspaceBackupError('main panel settings');
  }
  if (backup.version < sketchBackupVersion && current.floors.some(floor => floor.sketch)) {
    return new OlderWorkspaceBackupError('room sketches');
  }
  if (backup.version < panelPinBackupVersion && current.panelSettings?.placement) return new OlderWorkspaceBackupError('the panel pin');
  if (backup.version < workspaceVersion && current.floors.some(floor => Object.hasOwn(floor, 'level'))) {
    return new OlderWorkspaceBackupError('floor levels');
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
