import type { Directory } from './model.js';
import { previewPanelEdit, proposedSlots, vacatedSlots, type PanelEdit } from './panel-edit.js';
import type { SlotRequest } from './panel-layout-ui.js';
import { panelSlotLimit } from './panel-positions.js';
import { breakerName, byBreakerPosition } from './query.js';
import { save, StaleEdit } from './storage.js';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function setupPanelEditor(current: () => Directory, selectedBreaker: () => string | undefined,
  committed: (next: Directory) => void, focusSlot: (slot: number) => boolean, addBreakerAt: (slot: number) => void) {
  const trigger = get<HTMLButtonElement>('edit-panel-positions');
  const dialog = get<HTMLDialogElement>('panel-position-editor');
  const form = dialog.querySelector('form')!;
  const fields = get<HTMLFieldSetElement>('panel-position-fields');
  const change = get<HTMLSelectElement>('panel-position-change');
  const breakerFields = get('panel-breaker-fields');
  const breaker = get<HTMLSelectElement>('panel-position-breaker');
  const placement = get<HTMLSelectElement>('panel-position-placement');
  const start = get<HTMLInputElement>('panel-position-start');
  const startField = get('panel-position-start-field');
  const emptyField = get('panel-position-empty-field');
  const empty = get<HTMLInputElement>('panel-position-empty');
  const preview = get('panel-position-preview');
  const warning = get('panel-position-warning');
  const error = get('panel-position-error');
  const cancel = get<HTMLButtonElement>('panel-position-cancel');
  const confirm = get<HTMLButtonElement>('panel-position-save');
  const addBreaker = get<HTMLButtonElement>('panel-position-add');
  let before: Directory;
  // The slot the editor was opened from, if any.
  let target: number | null = null;
  let canAdd = false;
  let saving = false;
  let stale = false;

  const setBreakerFields = () => {
    const chosen = before.breakers.find(item => item.id === breaker.value);
    const slots = target === null ? chosen?.physicalSlots
      : chosen ? proposedSlots(before, chosen, target) : [target];
    placement.value = slots?.length === 2 ? 'pair' : slots ? 'single' : 'none';
    start.value = slots ? String(slots[0]) : '';
  };

  function updatePreview() {
    const editingBreaker = change.value === 'breaker';
    breakerFields.hidden = !editingBreaker;
    emptyField.hidden = editingBreaker;
    const hasStart = editingBreaker && placement.value !== 'none';
    startField.hidden = !hasStart;
    addBreaker.hidden = !canAdd || !editingBreaker || Boolean(breaker.value);
    const limit = panelSlotLimit(before);
    placement.querySelector<HTMLOptionElement>('option[value="pair"]')!.disabled = limit < 3;
    start.max = String(placement.value === 'pair' ? limit - 2 : limit);
    empty.max = String(limit);
    confirm.disabled = true;
    preview.textContent = warning.textContent = error.textContent = '';
    if (stale || before.revision !== current().revision) {
      stale = true;
      error.textContent = 'Not saved. The workspace changed. Cancel and reload before editing again.';
      return null;
    }
    let edit: PanelEdit;
    if (editingBreaker) {
      if (!breaker.value) {
        preview.textContent = 'Choose a breaker. You can add one in the directory.';
        return null;
      }
      if (hasStart && start.value === '') {
        preview.textContent = placement.value === 'pair'
          ? 'Enter the upper slot. The second slot is directly below it in the same column (two numbers higher).'
          : 'Enter the slot you want to record.';
        return null;
      }
      const slot = start.valueAsNumber;
      edit = { kind: 'breaker', breakerId: breaker.value, slots: !hasStart ? null
        : placement.value === 'pair' ? [slot, slot + 2] : [slot] };
    } else {
      if (empty.value === '') {
        preview.textContent = 'Enter the slot number.';
        return null;
      }
      edit = { kind: 'empty', slot: empty.valueAsNumber, marked: change.value === 'mark' };
    }

    try {
      const { next, displaced } = previewPanelEdit(before, edit);
      if (!next) {
        preview.textContent = edit.kind === 'empty'
          ? (edit.marked ? 'This slot is already marked empty.' : 'This slot is not marked empty.')
          : 'No change to the recorded breaker positions.';
        return null;
      }
      preview.textContent = edit.kind === 'breaker'
        ? edit.slots === null ? 'Remove the recorded position. Numbered labels may still appear as suggestions.'
          : 'Record ' + (edit.slots.length === 2 ? 'linked slots ' + edit.slots.join(' and ') : 'slot ' + edit.slots[0]) +
            ' for ' + breaker.selectedOptions[0]!.textContent + '.'
        : 'Slot ' + edit.slot + (edit.marked ? ' will be marked empty.' : ' will no longer be marked empty.');
      const notes: string[] = [];
      if (edit.kind === 'breaker' && edit.slots) {
        const vacated = vacatedSlots(before, edit.breakerId, edit.slots);
        if (vacated.length) {
          notes.push((vacated.length === 1 ? 'Slot ' : 'Slots ') + vacated.join(', ') + ' will no longer be linked to this breaker.');
        }
      }
      if (displaced.length) {
        notes.push('Overlapping labels will remain available below the layout. No breaker or device links will change: ' +
          displaced.map(item => item.breaker.name + ' (' + item.label + ')').join(', ') + '.');
      }
      warning.textContent = notes.join(' ');
      confirm.disabled = saving;
      return next;
    } catch (reason) {
      error.textContent = reason instanceof Error ? reason.message : 'Check the panel positions.';
      return null;
    }
  }

  function open(request?: SlotRequest) {
    if (dialog.open || saving) return;
    before = current();
    form.reset();
    stale = false;
    breaker.replaceChildren(new Option('Choose a breaker', ''), ...[...before.breakers].sort(byBreakerPosition)
      .map(item => new Option(breakerName(item), item.id)));
    target = request?.slot ?? null;
    canAdd = request?.canAdd ?? false;
    change.value = request?.change ?? 'breaker';
    empty.value = target === null ? '' : String(target);
    addBreaker.textContent = 'Add a new breaker at slot ' + target + '…';
    breaker.value = (request ? request.breakerId : selectedBreaker()) ?? '';
    setBreakerFields();
    updatePreview();
    dialog.showModal();
    dialog.scrollTop = 0;
  }
  trigger.onclick = () => open();
  addBreaker.onclick = () => {
    if (target === null || saving) return;
    dialog.close();
    addBreakerAt(target);
  };
  breaker.onchange = () => { setBreakerFields(); updatePreview(); };
  change.onchange = () => updatePreview();
  placement.onchange = () => updatePreview();
  start.oninput = () => updatePreview();
  empty.oninput = () => updatePreview();
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (saving) event.preventDefault(); };
  dialog.onclose = () => {
    if (dialog.open) return;
    // Canceling returns focus to the slot's own button; saving re-renders the slots, which drops it.
    if (target !== null && (document.activeElement?.closest('[data-slots]') || focusSlot(target))) return;
    trigger.focus();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving || confirm.disabled) return;
    const proposed = updatePreview();
    if (!proposed) return;
    saving = fields.disabled = cancel.disabled = confirm.disabled = true;
    let next: Directory;
    try {
      next = await save(before, { ...proposed, revision: crypto.randomUUID() });
    } catch (reason) {
      stale = reason instanceof StaleEdit;
      error.textContent = stale
        ? 'Not saved. The workspace changed in another tab. Cancel and reload before editing again.'
        : 'Not saved. Panel positions are unchanged. Check browser storage and try again.';
      confirm.disabled = stale;
      return;
    } finally {
      saving = fields.disabled = cancel.disabled = false;
    }
    dialog.close();
    committed(next);
  };
  return { open, enable() { trigger.disabled = false; } };
}
