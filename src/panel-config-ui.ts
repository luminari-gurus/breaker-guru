import type { Directory } from './model.js';
import { panelRoomChoices, previewPanelSettings, unassignedPanelRoom } from './panel-config.js';
import { maxConfiguredSlots, maxLayoutPosition } from './panel-positions.js';
import { savePanelSettings, StaleEdit } from './storage.js';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function setupPanelSettings(current: () => Directory, committed: (next: Directory) => void) {
  const trigger = get<HTMLButtonElement>('configure-panel');
  const dialog = get<HTMLDialogElement>('panel-settings');
  const form = dialog.querySelector('form')!;
  const fields = form.querySelector('fieldset')!;
  const room = get<HTMLSelectElement>('panel-settings-room');
  const count = get<HTMLInputElement>('panel-settings-count');
  const cancel = get<HTMLButtonElement>('panel-settings-cancel');
  const confirm = get<HTMLButtonElement>('panel-settings-save');
  const preview = get('panel-settings-preview');
  const error = get('panel-settings-error');
  let before: Directory;
  let saving = false;
  let stale = false;
  count.max = String(maxConfiguredSlots);

  function review() {
    preview.textContent = error.textContent = '';
    confirm.disabled = true;
    if (stale || current().revision !== before.revision) {
      stale = true;
      error.textContent = 'Not saved. The workspace changed. Cancel and reload before editing again.';
      return null;
    }
    const settings = { roomId: room.value || null, slotCount: count.value === '' && !count.validity.badInput ? null : count.valueAsNumber };
    try { previewPanelSettings(before, settings); }
    catch (reason) {
      error.textContent = reason instanceof Error ? reason.message : 'Check the panel settings.';
      return null;
    }
    preview.textContent = settings.slotCount === null
      ? 'Use the usual adaptive view up to ' + maxLayoutPosition + ' slots.'
      : 'Show ' + settings.slotCount + (settings.slotCount === 1 ? ' numbered slot.' : ' numbered slots.');
    if (before.panelSettings?.placement && settings.roomId !== before.panelSettings.roomId) {
      preview.textContent += ' Changing the room clears the panel pin from the map.';
    }
    confirm.disabled = saving || (settings.roomId === (before.panelSettings?.roomId ?? null) &&
      settings.slotCount === (before.panelSettings?.slotCount ?? null));
    return settings;
  }

  trigger.onclick = () => {
    if (dialog.open || saving) return;
    before = current();
    stale = false;
    room.replaceChildren(new Option(unassignedPanelRoom, ''), ...panelRoomChoices(before)
      .map(option => new Option(option.label, option.id)));
    room.value = before.panelSettings?.roomId ?? '';
    count.value = before.panelSettings?.slotCount?.toString() ?? '';
    review();
    dialog.showModal();
    dialog.scrollTop = 0;
  };
  count.oninput = room.onchange = review;
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (saving) event.preventDefault(); };
  dialog.onclose = () => { if (!dialog.open) trigger.focus(); };
  form.onsubmit = async event => {
    event.preventDefault();
    if (confirm.disabled || saving) return;
    const settings = review();
    if (!settings || confirm.disabled) return;
    saving = fields.disabled = cancel.disabled = confirm.disabled = true;
    let next: Directory;
    try {
      next = await savePanelSettings(before, settings);
    } catch (reason) {
      stale = reason instanceof StaleEdit;
      error.textContent = stale
        ? 'Not saved. The workspace changed in another tab. Cancel and reload before editing again.'
        : 'Not saved. ' + (reason instanceof Error && !(reason instanceof DOMException)
          ? reason.message : 'Panel settings are unchanged. Check browser storage and try again.');
      confirm.disabled = stale;
      return;
    } finally {
      saving = fields.disabled = cancel.disabled = false;
    }
    dialog.close();
    committed(next);
  };
  return () => { trigger.disabled = false; };
}
