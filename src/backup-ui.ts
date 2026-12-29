import { exportBackup, hasNonDirectoryData, LossyRestoreError } from './backup.js';
import {
  backupFilename, backupFreshness, describeRecency, localDate, onLastBackupChange, readLastBackup, recordLastBackup,
} from './backup-recency.js';
import { type Directory } from './model.js';
import { normalizeBackupPlan } from './plan-image.js';
import { clearWorkspace, restore, StaleEdit, withPersistedRevision } from './storage.js';
import {
  decodePortableBackup, exportWorkspace, hasUnsupportedWorkspaceData, maxWorkspaceBackupBytes,
  OlderWorkspaceBackupError, UnsupportedWorkspaceData, workspaceRestoreBlocker, type PortableBackup,
} from './workspace-backup.js';

const get = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;

function requestDownload(text: string, filename: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function countsFor(directory: Pick<Directory, 'floors' | 'rooms' | 'breakers' | 'points' | 'recordedEmptySlots' | 'panelSettings'>) {
  return [
    directory.floors.length, directory.rooms.length, directory.breakers.length, directory.points.length,
    directory.floors.filter(floor => floor.plan).length,
    directory.points.filter(point => point.placement).length,
    directory.points.filter(point => point.switchDetails).length,
    directory.breakers.reduce((sum, breaker) => sum + (breaker.physicalSlots?.length ?? 0), 0),
    directory.recordedEmptySlots?.length ?? 0,
    directory.floors.filter(floor => floor.sketch).length,
    directory.floors.reduce((sum, floor) => sum + (floor.sketch?.rooms.length ?? 0), 0),
    directory.panelSettings?.slotCount ?? 'Not configured',
    directory.panelSettings?.roomId != null ? 'Room assigned' + (directory.panelSettings.placement ? ', pin placed' : '') : 'Room unassigned',
  ];
}

export function setupBackup(
  current: () => Directory,
  restored: (next: Directory) => void,
  mayOpenPreview: () => boolean,
  isStale: () => boolean,
  noticeRevision: (revision: string | null) => void,
) {
  const download = get<HTMLButtonElement>('download-backup');
  const full = get<HTMLButtonElement>('download-full-backup');
  const choose = get<HTMLButtonElement>('choose-backup');
  const file = get<HTMLInputElement>('backup-file');
  const status = get('backup-status');
  const preview = get<HTMLDialogElement>('restore-preview');
  const error = get('restore-error');
  const confirm = get<HTMLButtonElement>('restore-confirm');
  const cancel = get<HTMLButtonElement>('restore-cancel');
  const erase = get<HTMLDialogElement>('erase-preview');
  const launchErase = get<HTMLButtonElement>('open-erase-preview');
  const eraseConfirm = get<HTMLButtonElement>('erase-confirm');
  const eraseCancel = get<HTMLButtonElement>('erase-cancel');
  const eraseInput = get<HTMLInputElement>('erase-phrase');
  const eraseError = get('erase-error');
  let pending: { backup: PortableBackup; before: Directory } | null = null;
  let pendingErase: Directory | null = null;
  let saving = false;
  let reading = false;
  let exporting = false;

  const recency = get('backup-recency');
  const unknown = 'Backup freshness is unknown. Keep a copy of this tab’s data before reloading.';
  let recencyCheck = 0;
  const syncRecency = async () => {
    if (!current()) return;
    const id = ++recencyCheck;
    const view = current().revision;
    if (isStale()) recency.textContent = describeRecency(null, view, true);
    try {
      await withPersistedRevision(revision => {
        if (id !== recencyCheck || view !== current().revision) return;
        const stale = view !== revision;
        if (stale) noticeRevision(revision);
        recency.textContent = describeRecency(readLastBackup(), view, stale);
      });
    } catch {
      if (id === recencyCheck) recency.textContent = unknown;
    }
  };

  const syncControls = () => {
    const partial = hasNonDirectoryData(current());
    const unsupported = hasUnsupportedWorkspaceData(current());
    download.disabled = exporting || reading;
    full.disabled = exporting || reading || unsupported;
    launchErase.disabled = unsupported;
    get('workspace-backup-guard').hidden = !unsupported;
    choose.disabled = reading || exporting || preview.open;
    download.textContent = partial ? 'Download partial directory backup' : 'Download directory backup';
  };
  const sync = () => {
    syncControls();
    void syncRecency();
  };

  const downloadSnapshot = async (format: 'workspace' | 'directory') => {
    const workspace = format === 'workspace';
    if (exporting || reading) return;
    const before = current();
    const trigger = workspace ? full : download;
    const hadFocus = document.activeElement === trigger;
    exporting = true;
    syncControls();
    status.textContent = 'Preparing the backup locally…';
    try {
      const { text, partial } = workspace
        ? { text: await exportWorkspace(before), partial: false }
        : exportBackup(before);
      const base = workspace ? 'breaker-guru-workspace'
        : partial ? 'breaker-guru-directory-partial' : 'breaker-guru-directory';
      const message = workspace ? 'Full backup download requested. It contains private plans and notes.'
        : partial ? 'This partial backup excludes data that is not in the directory format.'
          : 'Backup download requested. Keep this file private.';
      const send = () => {
        if (before.revision !== current().revision) throw new Error('The workspace changed. Download again.');
        const date = localDate(new Date());
        requestDownload(text, backupFilename(base, date));
        ++recencyCheck;
        return date;
      };
      let verified = false;
      try {
        await withPersistedRevision(revision => {
          verified = true;
          const { stale, record } = backupFreshness(before.revision, revision, partial);
          const date = send();
          if (record) recordLastBackup({ revision: before.revision, date });
          if (stale) noticeRevision(revision);
          recency.textContent = describeRecency(readLastBackup(), before.revision, stale);
          status.textContent = message + (stale
            ? ' It contains the older data shown in this tab. Reload the latest data and download again.' : '');
        });
      } catch (reason) {
        // Only a failed read permits fallback. Never retry a download or a changed workspace.
        if (verified) throw reason;
        send();
        recency.textContent = unknown;
        status.textContent = message + ' Freshness is unknown. Keep this file before reloading.';
      }
    } catch (reason) {
      status.textContent = 'Cannot export. ' + (reason instanceof Error ? reason.message : 'Reload and try again.');
      void syncRecency();
    } finally {
      exporting = false;
      syncControls();
      if (hadFocus && document.activeElement === document.body) trigger.focus({ preventScroll: true });
    }
  };
  download.onclick = () => downloadSnapshot('directory');
  full.onclick = () => downloadSnapshot('workspace');

  choose.onclick = () => { file.value = ''; file.click(); };
  file.onchange = async () => {
    const selected = file.files?.[0];
    file.value = '';
    if (!selected || reading || exporting || preview.open || erase.open) return;
    const before = current();
    reading = choose.disabled = true;
    status.textContent = 'Reading the backup file…';
    try {
      if (selected.size > maxWorkspaceBackupBytes) throw new Error('Workspace backups must be 32 MiB or smaller.');
      const bytes = await selected.arrayBuffer();
      let content: string;
      try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { throw new Error('The file is not valid UTF-8.'); }
      const backup = await decodePortableBackup(content, normalizeBackupPlan);
      if (!mayOpenPreview() || erase.open) {
        throw new Error('Finish or cancel the open editor or confirmation, then choose the backup file again.');
      }
      if (before.revision !== current().revision) throw new Error('The workspace changed. Choose the backup file again.');
      const incoming = backup.kind === 'directory' ? backup.backup.records : backup.directory;
      const currentCounts = countsFor(before);
      const incomingCounts = countsFor(incoming);
      const names = ['Floors', 'Rooms', 'Breakers', 'Devices', 'Floor plans', 'Placed pins', 'Switch records with settings or links',
        'Recorded breaker slots', 'Slots recorded empty', 'Room sketches', 'Sketched room rectangles',
        'Configured panel slots', 'Panel location'];
      get('restore-title').textContent = backup.kind === 'directory' ? 'Replace this directory?' : 'Replace this workspace?';
      get('restore-description').textContent = backup.kind === 'directory'
        ? 'Restoring replaces all current directory records in this browser. This does not merge records.'
        : 'Restoring replaces the current workspace in this browser, including its floor-plan images, room sketches, pins, switch controls, panel settings, floor levels and recorded panel positions. This does not merge records.';
      const counts = get('restore-counts');
      counts.replaceChildren(...names.map((name, index) => {
        const item = document.createElement('li');
        item.textContent = name + ': ' + currentCounts[index] + ' now → ' + incomingCounts[index] + ' after restore';
        return item;
      }));
      get('restore-partial').hidden = backup.kind !== 'directory' || !backup.backup.partial;
      const blocker = backup.kind === 'directory'
        ? (hasNonDirectoryData(before) ? new LossyRestoreError() : null)
        : workspaceRestoreBlocker(before, backup);
      confirm.textContent = backup.kind === 'directory' ? 'Replace directory' : 'Replace workspace';
      confirm.disabled = Boolean(blocker);
      error.textContent = blocker?.message ?? '';
      pending = { backup, before };
      status.textContent = '';
      preview.showModal();
      get('restore-title').focus({ preventScroll: true });
      preview.scrollTop = 0;
    } catch (reason) {
      status.textContent = 'Nothing was imported. ' + (reason instanceof Error ? reason.message : 'Cannot read this file.');
    } finally {
      reading = false;
      sync();
    }
  };

  cancel.onclick = () => preview.close();
  preview.oncancel = event => { if (saving) event.preventDefault(); };
  preview.onclose = () => {
    pending = null;
    sync();
    choose.focus();
  };

  preview.querySelector('form')!.onsubmit = async event => {
    event.preventDefault();
    if (saving || !pending || confirm.disabled) return;
    saving = confirm.disabled = cancel.disabled = true;
    error.textContent = '';
    const command = pending;
    let next: Directory;
    try {
      next = await restore(command.before, command.backup);
    } catch (reason) {
      const refused = reason instanceof LossyRestoreError || reason instanceof UnsupportedWorkspaceData ||
        reason instanceof OlderWorkspaceBackupError;
      error.textContent = reason instanceof StaleEdit
        ? 'Not restored. The directory changed in another tab. Cancel, reload and choose the file again.'
        : refused ? reason.message
          : 'Not restored. No changes were applied. Check browser storage and try again.';
      confirm.disabled = reason instanceof StaleEdit || refused;
      return;
    } finally {
      saving = cancel.disabled = false;
    }
    restored(next);
    status.textContent = command.backup.kind === 'workspace' ? 'Workspace restored in this browser.' : 'Directory restored in this browser.';
    preview.close();
  };

  let staleErase = false;
  launchErase.onclick = () => {
    if (hasUnsupportedWorkspaceData(current())) return;
    pendingErase = current();
    staleErase = false;
    eraseInput.value = '';
    eraseConfirm.disabled = true;
    eraseError.textContent = '';
    erase.showModal();
    get('erase-title').focus({ preventScroll: true });
    erase.scrollTop = 0;
  };
  eraseInput.oninput = () => { eraseConfirm.disabled = staleErase || eraseInput.value !== 'DELETE'; };
  eraseCancel.onclick = () => erase.close();
  erase.oncancel = event => { if (saving) event.preventDefault(); };
  erase.onclose = () => { pendingErase = null; launchErase.focus(); };
  erase.querySelector('form')!.onsubmit = async event => {
    event.preventDefault();
    if (saving || !pendingErase || eraseConfirm.disabled || eraseInput.value !== 'DELETE') return;
    saving = eraseConfirm.disabled = eraseCancel.disabled = eraseInput.disabled = true;
    eraseError.textContent = '';
    let next: Directory;
    try {
      next = await clearWorkspace(pendingErase);
    } catch (reason) {
      staleErase = reason instanceof StaleEdit || reason instanceof UnsupportedWorkspaceData;
      eraseError.textContent = reason instanceof StaleEdit
        ? 'Not deleted. The workspace changed in another tab. Cancel and reload first.'
        : reason instanceof UnsupportedWorkspaceData ? reason.message
          : 'Not deleted. Records and images are unchanged. Check browser storage and try again.';
      eraseConfirm.disabled = staleErase;
      return;
    } finally {
      saving = eraseCancel.disabled = eraseInput.disabled = false;
    }
    recordLastBackup(null);
    restored(next);
    status.textContent = 'Local workspace deleted. Downloaded files were not changed.';
    erase.close();
  };

  onLastBackupChange(syncRecency);
  window.addEventListener('focus', syncRecency);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void syncRecency();
  });
  return sync;
}
