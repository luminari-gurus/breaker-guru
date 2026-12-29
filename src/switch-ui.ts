import { deviceLabels } from './labels.js';
import { canBeControlled, controlStyles, wiringRoles, type Directory, type SwitchDetails } from './model.js';
import { textMatcher } from './query.js';
import { InvalidEdit, saveEdit, StaleEdit } from './storage.js';
import { controllerGroups, setControllingSwitches, setSwitchControls, targetGroups } from './switches.js';

const get = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;

export function setupSwitchEditor(current: () => Directory, committed: (next: Directory) => void,
                                  closed: (id: string) => void) {
  const dialog = get<HTMLDialogElement>('switch-editor');
  const fields = get<HTMLFieldSetElement>('switch-fields');
  const role = get<HTMLSelectElement>('switch-role');
  const style = get<HTMLSelectElement>('switch-style');
  const targets = get('switch-target-list');
  const search = get<HTMLInputElement>('switch-target-search');
  const count = get('switch-target-count');
  const cancel = get<HTMLButtonElement>('switch-cancel');
  const submit = get<HTMLButtonElement>('switch-save');
  const error = get('switch-error');
  let pending: { before: Directory; id: string; incoming: boolean } | null = null;
  let busy = false;

  const boxes = () => Array.from(targets.querySelectorAll<HTMLInputElement>('input'));

  // Filtering only hides rows. Checked devices stay selected, so report any out of view.
  function filterTargets() {
    const matches = textMatcher(search.value);
    for (const group of Array.from(targets.querySelectorAll('fieldset'))) {
      const location = group.querySelector('legend')!.textContent ?? '';
      const labels = Array.from(group.querySelectorAll('label'));
      for (const label of labels) label.hidden = !matches(label.textContent + ' ' + location);
      group.hidden = labels.every(label => label.hidden);
    }
    const all = boxes();
    const chosen = all.filter(input => input.checked);
    const hidden = chosen.filter(input => input.closest('label')!.hidden).length;
    const shown = all.filter(input => !input.closest('label')!.hidden).length;
    const empty = pending?.incoming ? 'No switches match' : 'No devices match';
    count.textContent = !all.length ? '' : (shown ? shown + ' of ' + all.length + ' shown' : empty) +
      ' · ' + chosen.length + ' selected' + (hidden ? ' (' + hidden + ' hidden by search)' : '');
  }
  search.oninput = filterTargets;
  targets.onchange = filterTargets;
  // Enter in the search box must not save the whole dialog.
  search.onkeydown = event => { if (event.key === 'Enter') event.preventDefault(); };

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
    const { before, id, incoming } = pending;
    const selected = boxes().filter(input => input.checked).map(input => input.value);
    const details: SwitchDetails = {
      role: role.value as SwitchDetails['role'] || null,
      style: style.value as SwitchDetails['style'] || null,
      targets: selected,
    };
    busy = fields.disabled = cancel.disabled = submit.disabled = true;
    error.textContent = '';
    let next: Directory;
    try {
      next = await saveEdit(before, current => incoming
        ? setControllingSwitches(current, id, selected)
        : setSwitchControls(current, id, details));
    } catch (reason) {
      const stale = reason instanceof StaleEdit;
      error.textContent = stale
        ? 'Not saved. The directory changed in another tab. Close this editor and reload before editing again.'
        : reason instanceof InvalidEdit ? 'Not saved. ' + reason.message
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
    if (!point || dialog.open || (point.kind !== 'Switch' && !canBeControlled(point.kind))) return;
    const incoming = point.kind !== 'Switch';
    pending = { before, id, incoming };
    const labels = deviceLabels(before);
    get('switch-title').textContent = incoming
      ? 'Controlling switches: ' + labels.get(id)!.label : 'Switch controls: ' + point.name;
    get('switch-explanation').textContent = (incoming
      ? 'Record which switches control this device.'
      : 'Record how this switch operates and which devices it controls.') +
      ' This does not change any breaker assignment or verify a circuit.';
    role.parentElement!.hidden = style.parentElement!.hidden = incoming;
    get('switch-targets').querySelector('legend')!.textContent = incoming ? 'Controlling switches' : 'Controlled devices';
    get('switch-targets').querySelector('p')!.textContent = incoming
      ? 'Select all recorded controllers. Clear a switch to remove only its link to this device.'
      : 'Choose existing lights, outlets, or hardwired equipment.';
    get('switch-search-label').textContent = incoming ? 'Search switches, rooms, or floors' : 'Search devices, rooms, or floors';
    submit.textContent = incoming ? 'Save controlling switches' : 'Save switch controls';
    role.replaceChildren(new Option('Unknown', ''), ...wiringRoles.map(value => new Option(value, value)));
    style.replaceChildren(new Option('Unknown', ''), ...controlStyles.map(value => new Option(value, value)));
    role.value = point.switchDetails?.role ?? '';
    style.value = point.switchDetails?.style ?? '';
    targets.replaceChildren();
    const groups = incoming ? controllerGroups(before, id) : targetGroups(before, id);
    search.value = '';
    search.parentElement!.hidden = !groups.length;
    if (!groups.length) targets.textContent = incoming ? 'No switches have been recorded.' : 'No eligible devices have been recorded.';
    for (const { name, points } of groups) {
      const group = document.createElement('fieldset');
      const legend = document.createElement('legend');
      legend.textContent = name;
      group.append(legend);
      for (const item of points) {
        const label = document.createElement('label');
        label.className = 'pick';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.value = item.id;
        input.checked = incoming ? item.switchDetails?.targets.includes(id) ?? false
          : point.switchDetails?.targets.includes(item.id) ?? false;
        const info = labels.get(item.id);
        input.setAttribute('aria-label', (info?.label ?? item.name) + ' · ' + item.kind);
        label.append(input, (info?.shortName ?? item.name) + ' · ' + item.kind);
        group.append(label);
      }
      targets.append(group);
    }
    filterTargets();
    error.textContent = '';
    submit.disabled = incoming && !groups.length;
    dialog.showModal();
    get('switch-title').focus({ preventScroll: true });
    dialog.scrollTop = 0;
  };
}
