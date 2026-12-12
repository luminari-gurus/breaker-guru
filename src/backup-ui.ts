import {
  decodeBackup, exportBackup, hasNonDirectoryData, LossyRestoreError, maxBackupBytes, type Backup,
} from './backup.js';
import { type Directory } from './model.js';
import { restore, StaleEdit } from './storage.js';

const get = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;

export function setupBackup(
  current: () => Directory,
  restored: (next: Directory) => void,
  mayOpenPreview: () => boolean,
) {
  const download = get<HTMLButtonElement>('download-backup');
  const choose = get<HTMLButtonElement>('choose-backup');
  const file = get<HTMLInputElement>('backup-file');
  const status = get('backup-status');
  const preview = get<HTMLDialogElement>('restore-preview');
  const error = get('restore-error');
  const confirm = get<HTMLButtonElement>('restore-confirm');
  const cancel = get<HTMLButtonElement>('restore-cancel');
  let pending: { backup: Backup; before: Directory } | null = null;
  let saving = false;
  let reading = false;

  const sync = () => {
    const partial = hasNonDirectoryData(current());
    download.disabled = false;
    choose.disabled = reading || preview.open;
    download.textContent = partial ? 'Download partial directory backup' : 'Download directory backup';
  };

  download.onclick = () => {
    try {
      const { text, partial } = exportBackup(current());
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = partial ? 'breaker-guru-directory-partial.json' : 'breaker-guru-directory.json';
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      status.textContent = partial
        ? 'This partial backup excludes data that is not in the directory format.'
        : 'Backup download requested. Keep this file private.';
    } catch (reason) {
      status.textContent = 'Cannot export. ' + (reason instanceof Error ? reason.message : 'Try again.');
    }
  };

  choose.onclick = () => { file.value = ''; file.click(); };
  file.onchange = async () => {
    const selected = file.files?.[0];
    file.value = '';
    if (!selected || reading || preview.open) return;
    reading = choose.disabled = true;
    status.textContent = 'Reading the backup file…';
    try {
      if (selected.size > maxBackupBytes) throw new Error('Directory backups must be 1 MB or smaller.');
      const bytes = await selected.arrayBuffer();
      let content: string;
      try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { throw new Error('The file is not valid UTF-8.'); }
      const backup = decodeBackup(content);
      // A file read yields to UI events. Do not place this preview over an
      // open edit or operation: its pre-restore draft could otherwise remain
      // live after replacing the directory, even for a record with the same ID.
      if (!mayOpenPreview()) {
        throw new Error('Finish or cancel the open editor or confirmation, then choose the backup file again.');
      }
      const before = current();
      const counts = get('restore-counts');
      const entries = [
        ['Floors', before.floors.length, backup.records.floors.length],
        ['Rooms', before.rooms.length, backup.records.rooms.length],
        ['Breakers', before.breakers.length, backup.records.breakers.length],
        ['Devices', before.points.length, backup.records.points.length],
      ] as const;
      counts.replaceChildren(...entries.map(([name, oldCount, newCount]) => {
        const item = document.createElement('li');
        item.textContent = name + ': ' + oldCount + ' now → ' + newCount + ' after restore';
        return item;
      }));
      get('restore-partial').hidden = !backup.partial;
      const blocked = hasNonDirectoryData(before);
      confirm.disabled = blocked;
      error.textContent = blocked ? new LossyRestoreError().message : '';
      pending = { backup, before };
      status.textContent = '';
      preview.showModal();
      get('restore-title').focus({ preventScroll: true });
      preview.scrollTop = 0;
    } catch (reason) {
      status.textContent = 'Nothing was imported. ' + (reason instanceof Error ? reason.message : 'Cannot read this file.');
    } finally {
      // Keep the launcher unavailable until the preview is closed, so a
      // second file cannot replace the pending snapshot.
      reading = false;
      choose.disabled = preview.open;
    }
  };

  cancel.onclick = () => preview.close();
  preview.oncancel = event => { if (saving) event.preventDefault(); };
  preview.onclose = () => {
    pending = null;
    choose.disabled = false;
    choose.focus();
  };

  preview.querySelector('form')!.onsubmit = async event => {
    event.preventDefault();
    if (saving || !pending || confirm.disabled) return;
    saving = confirm.disabled = cancel.disabled = true;
    error.textContent = '';
    try {
      const next = await restore(pending.before, pending.backup);
      restored(next);
      status.textContent = 'Directory restored in this browser.';
      preview.close();
    } catch (reason) {
      error.textContent = reason instanceof StaleEdit
        ? 'Not restored. The directory changed in another tab. Cancel, reload and choose the file again.'
        : reason instanceof LossyRestoreError ? reason.message
          : 'Not restored. No changes were applied. Check browser storage and try again.';
      confirm.disabled = reason instanceof StaleEdit || reason instanceof LossyRestoreError;
    } finally {
      saving = cancel.disabled = false;
    }
  };
  return sync;
}
