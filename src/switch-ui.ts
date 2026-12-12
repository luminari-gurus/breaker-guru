import { canBeControlled, controlStyles, wiringRoles, type Directory, type SwitchDetails } from './model.js';
import { byName } from './query.js';
import { save, StaleEdit } from './storage.js';
import { setSwitchControls } from './switches.js';

const get = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;

export function setupSwitchEditor(current: () => Directory, committed: (next: Directory) => void,
                                  closed: (id: string) => void) {
  const dialog = get<HTMLDialogElement>('switch-editor');
  const fields = get<HTMLFieldSetElement>('switch-fields');
  const role = get<HTMLSelectElement>('switch-role');
  const style = get<HTMLSelectElement>('switch-style');
  const targets = get('switch-target-list');
  const cancel = get<HTMLButtonElement>('switch-cancel');
  const submit = get<HTMLButtonElement>('switch-save');
  const error = get('switch-error');
  let pending: { before: Directory; id: string } | null = null;
  let busy = false;

  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (busy) event.preventDefault(); };
  dialog.onclose = () => {
    const id = pending?.id;
    pending = null;
    if (id) closed(id);
  };
  dialog.querySelector('form')!.onsubmit = async event => {
    event.preventDefault();
    if (busy || !pending || submit.disabled) return;
    const { before, id } = pending;
    const details: SwitchDetails = {
      role: role.value as SwitchDetails['role'] || null,
      style: style.value as SwitchDetails['style'] || null,
      targets: Array.from(targets.querySelectorAll<HTMLInputElement>('input:checked'), input => input.value),
    };
    busy = fields.disabled = cancel.disabled = submit.disabled = true;
    error.textContent = '';
    let next: Directory;
    try {
      next = await save(before, setSwitchControls(before, id, details));
    } catch (reason) {
      const stale = reason instanceof StaleEdit;
      error.textContent = stale
        ? 'Not saved. The directory changed in another tab. Close this editor and reload before editing again.'
        : 'Not saved. The recorded controls are unchanged. Check browser storage and try again.';
      submit.disabled = stale;
      return;
    } finally {
      busy = fields.disabled = cancel.disabled = false;
    }
    committed(next);
    dialog.close();
  };

  return (id: string) => {
    const before = current();
    const point = before.points.find(item => item.id === id);
    if (point?.kind !== 'Switch' || dialog.open) return;
    pending = { before, id };
    get('switch-title').textContent = 'Switch controls: ' + point.name;
    role.replaceChildren(new Option('Unknown', ''), ...wiringRoles.map(value => new Option(value, value)));
    style.replaceChildren(new Option('Unknown', ''), ...controlStyles.map(value => new Option(value, value)));
    role.value = point.switchDetails?.role ?? '';
    style.value = point.switchDetails?.style ?? '';
    targets.replaceChildren();
    const eligible = before.points.filter(item => canBeControlled(item.kind)).sort(byName);
    if (!eligible.length) targets.textContent = 'No eligible devices have been recorded.';
    for (const item of eligible) {
      const floor = before.floors.find(entry => entry.id === item.floorId)?.name;
      const room = before.rooms.find(entry => entry.id === item.roomId)?.name;
      const label = document.createElement('label');
      label.className = 'pick';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = item.id;
      input.checked = point.switchDetails?.targets.includes(item.id) ?? false;
      label.append(input, [item.name, item.kind, floor, room].filter(Boolean).join(' · '));
      targets.append(label);
    }
    error.textContent = '';
    submit.disabled = false;
    dialog.showModal();
    get('switch-title').focus({ preventScroll: true });
    dialog.scrollTop = 0;
  };
}
