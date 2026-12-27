import { deviceLabels } from './labels.js';
import { controlStyles, wiringRoles, type Directory, type SwitchDetails } from './model.js';
import { textMatcher } from './query.js';
import { InvalidEdit, saveEdit, StaleEdit } from './storage.js';
import { setSwitchControls, targetGroups } from './switches.js';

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
  let pending: { before: Directory; id: string } | null = null;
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
    count.textContent = !all.length ? '' : (shown ? shown + ' of ' + all.length + ' shown' : 'No devices match') +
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
    const { before, id } = pending;
    const details: SwitchDetails = {
      role: role.value as SwitchDetails['role'] || null,
      style: style.value as SwitchDetails['style'] || null,
      targets: boxes().filter(input => input.checked).map(input => input.value),
    };
    busy = fields.disabled = cancel.disabled = submit.disabled = true;
    error.textContent = '';
    let next: Directory;
    try {
      next = await saveEdit(before, current => setSwitchControls(current, id, details));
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
    if (point?.kind !== 'Switch' || dialog.open) return;
    pending = { before, id };
    get('switch-title').textContent = 'Switch controls: ' + point.name;
    role.replaceChildren(new Option('Unknown', ''), ...wiringRoles.map(value => new Option(value, value)));
    style.replaceChildren(new Option('Unknown', ''), ...controlStyles.map(value => new Option(value, value)));
    role.value = point.switchDetails?.role ?? '';
    style.value = point.switchDetails?.style ?? '';
    targets.replaceChildren();
    const groups = targetGroups(before, id);
    const labels = deviceLabels(before);
    search.value = '';
    search.parentElement!.hidden = !groups.length;
    if (!groups.length) targets.textContent = 'No eligible devices have been recorded.';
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
        input.checked = point.switchDetails?.targets.includes(item.id) ?? false;
        const info = labels.get(item.id);
        input.setAttribute('aria-label', (info?.label ?? item.name) + ' · ' + item.kind);
        label.append(input, (info?.shortName ?? item.name) + ' · ' + item.kind);
        group.append(label);
      }
      targets.append(group);
    }
    filterTargets();
    error.textContent = '';
    submit.disabled = false;
    dialog.showModal();
    get('switch-title').focus({ preventScroll: true });
    dialog.scrollTop = 0;
  };
}
