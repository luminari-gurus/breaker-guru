import { deviceLabels } from './labels.js';
import { breakerName } from './query.js';
import type { Directory } from './model.js';
import { previewVerify, verifyAssignment } from './operations.js';
import { InvalidEdit, saveEdit, StaleEdit } from './storage.js';

const get = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;

export function setupVerify(current: () => Directory, committed: (next: Directory, id: string) => void) {
  const dialog = get<HTMLDialogElement>('verify-editor');
  const fields = get<HTMLFieldSetElement>('verify-fields');
  const evidence = get<HTMLInputElement>('verify-evidence');
  const cancel = get<HTMLButtonElement>('verify-cancel');
  const submit = get<HTMLButtonElement>('verify-save');
  const error = get('verify-error');
  let pending: { before: Directory; id: string } | null = null;
  let busy = false;

  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (busy) event.preventDefault(); };
  dialog.onclose = () => { pending = null; };
  dialog.querySelector('form')!.onsubmit = async event => {
    event.preventDefault();
    if (busy || !pending || submit.disabled) return;
    const { before, id } = pending;
    busy = fields.disabled = cancel.disabled = submit.disabled = true;
    error.textContent = '';
    let next: Directory;
    const note = evidence.value;
    let stale = false;
    try {
      next = await saveEdit(before, current => verifyAssignment(current, id, note));
    } catch (reason) {
      stale = reason instanceof StaleEdit;
      error.textContent = stale
        ? 'Not saved. The directory changed in another tab. Cancel and reload before trying again.'
        : reason instanceof InvalidEdit ? 'Not saved. ' + reason.message
        : 'Not saved. The link is still inferred. Check browser storage and try again.';
      return;
    } finally {
      busy = fields.disabled = cancel.disabled = false;
      submit.disabled = stale;
    }
    dialog.close();
    committed(next, id);
  };

  return (id: string) => {
    if (dialog.open) return;
    const before = current();
    const { point, breaker } = previewVerify(before, id);
    const label = deviceLabels(before).get(point.id)?.label ?? point.name;
    pending = { before, id };
    get('verify-title').textContent = 'Mark verified: ' + point.name;
    get('verify-link').textContent = label + ' → Breaker ' + breakerName(breaker);
    evidence.value = point.assignment.evidence ?? '';
    error.textContent = '';
    submit.disabled = false;
    dialog.showModal();
    get('verify-title').focus({ preventScroll: true });
    dialog.scrollTop = 0;
  };
}
