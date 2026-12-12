import { emptyDirectory, validate, type Directory } from './model.js';

const storeName = 'workspaces';
const key = 'sample';

export class StaleEdit extends Error {}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('breaker-guru', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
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
