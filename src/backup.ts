import { validate, type Directory } from './model.js';

const format = 'breaker-guru-directory';
export const maxBackupBytes = 1_048_576;
export const backupVersion = 1;
type Records = Pick<Directory, 'floors' | 'rooms' | 'breakers' | 'points'>;

export type Backup = {
  format: typeof format;
  version: typeof backupVersion;
  partial: boolean;
  records: Records;
};

const directoryKeys = ['schemaVersion', 'revision', 'floors', 'rooms', 'breakers', 'points'];
const recordKeys = ['floors', 'rooms', 'breakers', 'points'];
const floorKeys = ['id', 'name'];
const roomKeys = ['id', 'floorId', 'name'];
const breakerKeys = ['id', 'panelId', 'name', 'positions', 'panelLabel', 'amps', 'poles'];
const pointKeys = ['id', 'floorId', 'roomId', 'name', 'kind', 'assignment'];
const assignmentKeys = ['breakerId', 'confidence', 'evidence'];

export function exactKeys(value: unknown, keys: readonly string[]): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

// IndexedDB preserves enumerable own fields attached to arrays, while JSON
// silently discards them. Require index-only dense arrays for lossless export
// or for replacing the current snapshot with either supported format.
export function indexedArrayOnly(rows: readonly unknown[]): boolean {
  if (!Array.isArray(rows)) return false;
  const keys = Object.keys(rows);
  return rows.length === keys.length && keys.every((key, index) => key === String(index));
}

function exactRecords(records: Records): boolean {
  return [records.floors, records.rooms, records.breakers, records.points].every(indexedArrayOnly) &&
    records.floors.every(record => exactKeys(record, floorKeys)) &&
    records.rooms.every(record => exactKeys(record, roomKeys)) &&
    records.breakers.every(record => exactKeys(record, breakerKeys) && indexedArrayOnly(record.positions)) &&
    records.points.every(record =>
      exactKeys(record, pointKeys) &&
      (record.assignment === null || exactKeys(record.assignment, assignmentKeys)));
}

// Additional workspace fields (for example future plan blobs or map placement)
// are outside this portable format. Export only the known fields and label
// the result partial; never replace a workspace holding anything outside it.
export function hasNonDirectoryData(directory: Directory): boolean {
  return !exactKeys(directory, directoryKeys) || !exactRecords(directory);
}

function recordSnapshot(directory: Directory): Records {
  return {
    floors: directory.floors.map(({ id, name }) => ({ id, name })),
    rooms: directory.rooms.map(({ id, floorId, name }) => ({ id, floorId, name })),
    breakers: directory.breakers.map(({ id, panelId, name, positions, panelLabel, amps, poles }) =>
      ({ id, panelId, name, positions: [...positions], panelLabel, amps, poles })),
    points: directory.points.map(({ id, floorId, roomId, name, kind, assignment }) => ({
      id, floorId, roomId, name, kind, assignment: assignment === null ? null : {
        breakerId: assignment.breakerId, confidence: assignment.confidence, evidence: assignment.evidence,
      },
    })),
  };
}

function enforceSize(text: string) {
  if (text.length > maxBackupBytes || new TextEncoder().encode(text).byteLength > maxBackupBytes) {
    throw new Error('Directory backups must be 1 MB or smaller.');
  }
}

export function exportBackup(directory: Directory) {
  validate(directory);
  const partial = hasNonDirectoryData(directory);
  const backup: Backup = {
    format, version: backupVersion, partial, records: recordSnapshot(directory),
  };
  const text = JSON.stringify(backup);
  enforceSize(text);
  return { text, partial };
}

export function decodeBackup(text: string): Backup {
  enforceSize(text);
  let data: unknown;
  try { data = JSON.parse(text); }
  catch { throw new Error('This file is not valid backup JSON.'); }
  if (!exactKeys(data, ['format', 'version', 'partial', 'records'])) {
    throw new Error('This is not a Breaker Guru directory backup.');
  }
  const candidate = data as Backup;
  if (candidate.format !== format || candidate.version !== backupVersion) {
    throw new Error('This directory backup format or version is unsupported.');
  }
  if (typeof candidate.partial !== 'boolean' || !exactKeys(candidate.records, recordKeys)) {
    throw new Error('The directory backup has unsupported fields.');
  }
  try {
    const directory: Directory = { schemaVersion: 2, revision: null, ...candidate.records };
    validate(directory);
    if (!exactRecords(candidate.records)) throw new Error();
  } catch {
    throw new Error('The directory backup contains invalid records or references.');
  }
  return candidate;
}

export class LossyRestoreError extends Error {
  constructor() {
    super('Restore is blocked because this workspace has data that a directory-only backup cannot replace.');
  }
}

export function replacementFromBackup(directory: Directory, backup: Backup): Directory {
  if (hasNonDirectoryData(directory)) throw new LossyRestoreError();
  if (backup.format !== format || backup.version !== backupVersion || !exactKeys(backup.records, recordKeys)) {
    throw new Error('This directory backup cannot be restored.');
  }
  const replacement: Directory = {
    schemaVersion: 2, revision: crypto.randomUUID(), ...backup.records,
  };
  validate(replacement);
  if (hasNonDirectoryData(replacement)) throw new Error('Directory-only backups cannot add other workspace data.');
  return replacement;
}
