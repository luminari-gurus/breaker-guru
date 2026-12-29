const key = 'breaker-guru-last-backup';

export type LastBackup = { revision: string | null; date: string };

const pad = (value: number, length = 2) => String(value).padStart(length, '0');
export const localDate = (now: Date) =>
  pad(now.getFullYear(), 4) + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());

export const backupFilename = (base: string, date: string) => base + '-' + date + '.json';

export function parseLastBackup(text: string | null): LastBackup | null {
  try {
    const value = JSON.parse(text ?? 'null');
    return value && (value.revision === null || typeof value.revision === 'string') &&
      typeof value.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.date)
      ? { revision: value.revision, date: value.date } : null;
  } catch { return null; }
}

export function backupFreshness(view: string | null, persisted: string | null, partial: boolean) {
  const stale = view !== persisted;
  return { stale, record: !stale && !partial };
}

export function describeRecency(last: LastBackup | null, revision: string | null, stale: boolean) {
  if (stale) return 'This tab is showing older data. Reload the latest data before making a backup.';
  if (!last) return 'No complete backup is recorded in this browser.';
  return 'Last complete backup download: ' + last.date + '. ' + (last.revision === revision
    ? 'No changes since then.'
    : 'The workspace has changed since then.');
}

// Kept beside, not inside, the workspace: IndexedDB snapshots and backup files
// stay unchanged. This is only a hint, so blocked storage never fails an export.
export function readLastBackup(): LastBackup | null {
  try { return parseLastBackup(localStorage.getItem(key)); } catch { return null; }
}

export function recordLastBackup(last: LastBackup | null) {
  try {
    if (last) localStorage.setItem(key, JSON.stringify(last));
    else localStorage.removeItem(key);
  } catch { /* The indicator keeps its previous value. */ }
}

export function onLastBackupChange(listener: () => void) {
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) listener();
  });
}
