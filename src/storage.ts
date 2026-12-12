import { emptyDirectory, migrateLegacy, validate, type Directory } from './model.js';

const storeName = 'workspaces';
const key = 'sample';

export class StaleEdit extends Error {}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('breaker-guru', 2);
    request.onupgradeneeded = event => {
      if (event.oldVersion === 0) {
        request.result.createObjectStore(storeName);
        return;
      }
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
async function transact(write?: { expected: string | null; next: Directory }): Promise<Directory> {
  const db = await open();
  try {
    return await new Promise<Directory>((resolve, reject) => {
      const tx = db.transaction(storeName, write ? 'readwrite' : 'readonly');
      const store = tx.objectStore(storeName);
      const request = store.get(key);
      let result: Directory;
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => resolve(result);
      request.onsuccess = () => {
        try {
          const current: unknown = request.result === undefined ? emptyDirectory() : request.result;
          validate(current);
          result = current;
          if (write) {
            if (current.revision !== write.expected) throw new StaleEdit();
            validate(write.next);
            store.put(write.next, key);
            result = write.next;
          }
        } catch (error) {
          tx.abort();
          reject(error);
        }
      };
    });
  } finally {
    db.close();
  }
}

export const load = () => transact();
export const save = (previous: Directory, next: Directory) =>
  transact({ expected: previous.revision, next });
