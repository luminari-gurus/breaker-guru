import { emptyDirectory, migrateLegacy, validate, type Directory } from './model.js';
import { applyPanelSettings } from './panel-config.js';
import { type PanelSettings } from './panel-positions.js';
import { announceRevision } from './revision-notice.js';
import { type SketchScale } from './room-scale.js';
import { editSketchRoom, type SketchRoomEdit } from './sketch-edit.js';
import { setSketchScale } from './sketch-scale.js';

import { replacementFromBackup } from './backup.js';
import { replacementFromWorkspace, requireFullSupport, UnsupportedWorkspaceData, type PortableBackup } from './workspace-backup.js';

const storeName = 'workspaces';
const key = 'sample';
const resetKey = 'workspace-reset-revision';

export class StaleEdit extends Error {}
export class InvalidEdit extends Error {}

// Apply synchronous edits to the snapshot read inside the write transaction.
type InventoryEdit = (current: Directory) => Directory;

function editInventory(current: Directory, edit: InventoryEdit): Directory {
  try { return edit(current); }
  catch (error) {
    throw new InvalidEdit(error instanceof Error ? error.message : 'Check your entries.');
  }
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('breaker-guru', 8);
    request.onupgradeneeded = event => {
      if (event.oldVersion === 0) {
        request.result.createObjectStore(storeName);
        return;
      }
      // Versions 2–7 keep their snapshots without a rewrite. Opening v8
      // fences out older apps that do not understand sketch scales.
      if (event.oldVersion !== 1) return;
      const tx = request.transaction!;
      const store = tx.objectStore(storeName);
      const read = store.get(key);
      read.onsuccess = () => {
        if (read.result === undefined) return;
        try {
          store.put(migrateLegacy(read.result), key);
        } catch {
          tx.abort();
        }
      };
    };
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Close the other directory tabs and reload.'));
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

// One atomic snapshot keeps outlet and breaker references together. Compare
// revisions inside the write transaction so stale tabs cannot erase newer edits.
type Write = { expected: string | null } &
  ({ kind: 'save'; next: Directory } | { kind: 'restore'; backup: PortableBackup } | { kind: 'delete' } |
    { kind: 'edit'; edit: InventoryEdit } |
    { kind: 'edit-sketch-room'; floorId: string; edit: SketchRoomEdit } |
    { kind: 'scale-sketch'; floorId: string; scale: SketchScale | null } |
    { kind: 'configure-panel'; settings: Omit<PanelSettings, 'placement'> });

async function transact(write?: Write, inspect?: (revision: Directory['revision']) => void): Promise<Directory> {
  const db = await open();
  try {
    if (db.objectStoreNames.length !== 1 || !db.objectStoreNames.contains(storeName)) {
      throw new UnsupportedWorkspaceData();
    }
    return await new Promise<Directory>((resolve, reject) => {
      const tx = db.transaction(storeName, write ? 'readwrite' : 'readonly');
      const store = tx.objectStore(storeName);
      const keys = store.getAllKeys();
      let result: Directory;
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => {
        if (write) announceRevision(result.revision);
        resolve(result);
      };
      const abort = (error: unknown) => { tx.abort(); reject(error); };
      keys.onsuccess = () => {
        if (keys.result.length > 1 || keys.result.some(keyValue => keyValue !== key && keyValue !== resetKey)) {
          abort(new UnsupportedWorkspaceData());
          return;
        }
        const erased = keys.result[0] === resetKey;
        const request = store.get(erased ? resetKey : key);
        request.onsuccess = () => {
          try {
            const current: unknown = erased
              ? { ...emptyDirectory(), revision: request.result }
              : request.result === undefined ? emptyDirectory() : request.result;
            validate(current);
            result = current;
            if (!write) {
              inspect?.(current.revision);
              return;
            }
            if (current.revision !== write.expected) throw new StaleEdit();
            if (write.kind === 'delete') {
              requireFullSupport(current);
              // This opaque revision is the only value retained after delete.
              // It makes a pre-delete draft stale even across empty snapshots.
              const revision = crypto.randomUUID();
              store.delete(key);
              store.put(revision, resetKey);
              result = { ...emptyDirectory(), revision };
              return;
            }
            const next = write.kind === 'save' ? write.next
              : write.kind === 'edit' ? editInventory(current, write.edit)
              : write.kind === 'edit-sketch-room' ? editSketchRoom(current, write.floorId, write.edit)
              : write.kind === 'scale-sketch' ? setSketchScale(current, write.floorId, write.scale)
              : write.kind === 'configure-panel' ? applyPanelSettings(current, write.settings)
              : write.backup.kind === 'directory' ? replacementFromBackup(current, write.backup.backup)
                : replacementFromWorkspace(current, write.backup);
            validate(next);
            store.put(next, key);
            store.delete(resetKey);
            result = next;
          } catch (error) { abort(error); }
        };
      };
    });
  } finally {
    db.close();
  }
}

export const load = () => transact();
// Run synchronously inside the readonly transaction so another tab cannot
// commit an edit between the revision check and the backup marker update.
export const withPersistedRevision = (inspect: (revision: Directory['revision']) => void) =>
  transact(undefined, inspect);

export const save = (previous: Directory, next: Directory) =>
  transact({ expected: previous.revision, kind: 'save', next });

export const restore = (previous: Directory, backup: PortableBackup) =>
  transact({ expected: previous.revision, kind: 'restore', backup });

export const clearWorkspace = (previous: Directory) =>
  transact({ expected: previous.revision, kind: 'delete' });

export const saveEdit = (previous: Directory, edit: InventoryEdit) =>
  transact({ expected: previous.revision, kind: 'edit', edit });

export const saveSketchRoom = (previous: Directory, floorId: string, edit: SketchRoomEdit) =>
  transact({ expected: previous.revision, kind: 'edit-sketch-room', floorId, edit });

export const saveSketchScale = (previous: Directory, floorId: string, scale: SketchScale | null) =>
  transact({ expected: previous.revision, kind: 'scale-sketch', floorId, scale });

export const savePanelSettings = (previous: Directory, settings: Omit<PanelSettings, 'placement'>) =>
  transact({ expected: previous.revision, kind: 'configure-panel', settings });
