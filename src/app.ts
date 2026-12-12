import { applyEdit, type Directory, type Edit } from './model.js';
import { load, save, StaleEdit } from './storage.js';

const element = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!;

const status = element('#status');
const addBreaker = element<HTMLButtonElement>('#add-breaker');
const addOutlet = element<HTMLButtonElement>('#add-outlet');
const editor = element<HTMLDialogElement>('dialog');
const form = element<HTMLFormElement>('form');
const fields = element<HTMLFieldSetElement>('fieldset');
const nameInput = element<HTMLInputElement>('#name');
const position = element<HTMLInputElement>('#position');
const amps = element<HTMLInputElement>('#amps');
const assignment = element<HTMLSelectElement>('#assignment');
const error = element('#error');
const cancel = element<HTMLButtonElement>('#cancel');
const submit = element<HTMLButtonElement>('#save');
let directory: Directory;
let editing: { kind: Edit['kind']; id?: string };

function text(tag: string, value: string) {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
}

function button(label: string, style: string, action: () => void) {
  const node = document.createElement('button');
  node.textContent = label;
  node.className = style;
  node.onclick = action;
  return node;
}

const breakerName = (b: Directory['breakers'][number]) => b.position + ' · ' + b.name;

function edit(kind: Edit['kind'], id?: string) {
  editing = { kind, id };
  form.reset();
  error.textContent = '';
  const isBreaker = kind === 'breaker';
  element('#editor-title').textContent = (id ? 'Edit ' : 'Add ') + kind;
  element('#breaker-fields').hidden = !isBreaker;
  position.required = isBreaker;
  element('#outlet-fields').hidden = isBreaker;
  if (isBreaker) {
    const row = directory.breakers.find(item => item.id === id);
    nameInput.value = row?.name ?? '';
    position.value = row?.position ?? '';
    amps.value = row?.amps?.toString() ?? '';
  } else {
    const row = directory.outlets.find(item => item.id === id);
    nameInput.value = row?.name ?? '';
    assignment.replaceChildren(new Option('Unassigned', ''));
    for (const b of directory.breakers) assignment.add(new Option(breakerName(b), b.id));
    assignment.value = row?.breakerId ?? '';
  }
  editor.showModal();
}

function row(kind: Edit['kind'], id: string, name: string) {
  const article = document.createElement('article');
  article.tabIndex = -1;
  article.id = id;
  const header = document.createElement('div');
  header.className = 'row-head';
  const change = button('Edit', 'secondary', () => edit(kind, id));
  change.setAttribute('aria-label', 'Edit ' + kind + ': ' + name);
  header.append(text('h3', name), change);
  article.append(header);
  return article;
}

function link(id: string, name: string) {
  return button(name, 'link', () => document.getElementById(id)?.focus());
}

function render() {
  const breakers = element('#breakers');
  const outlets = element('#outlets');
  breakers.replaceChildren();
  outlets.replaceChildren();
  for (const b of directory.breakers) {
    const card = row('breaker', b.id, breakerName(b));
    card.append(text('p', b.amps === null ? 'Rating unknown' : b.amps + ' A'));
    const linked = directory.outlets.filter(outlet => outlet.breakerId === b.id);
    card.append(text('p', linked.length ? 'Linked outlets · Inferred' : 'No linked outlets'));
    for (const outlet of linked) card.append(link(outlet.id, outlet.name));
    breakers.append(card);
  }
  for (const outlet of directory.outlets) {
    const card = row('outlet', outlet.id, outlet.name);
    const b = directory.breakers.find(item => item.id === outlet.breakerId);
    card.append(text('p', b ? 'Linked breaker · Inferred' : 'Unassigned'));
    if (b) card.append(link(b.id, breakerName(b)));
    outlets.append(card);
  }
  if (!breakers.childElementCount) {
    const hint = text('p', 'Add a panel position and label. The amp rating can wait.');
    hint.className = 'empty';
    breakers.append(hint);
  }
  if (!outlets.childElementCount) {
    const hint = text('p', 'Name an outlet now. You can link it to a breaker later.');
    hint.className = 'empty';
    outlets.append(hint);
  }
}

function busy(value: boolean) {
  fields.disabled = cancel.disabled = submit.disabled = value;
  submit.textContent = value ? 'Saving…' : 'Save';
}

addBreaker.onclick = () => edit('breaker');
addOutlet.onclick = () => edit('outlet');
cancel.onclick = () => editor.close();
editor.oncancel = event => { if (submit.disabled) event.preventDefault(); };

form.onsubmit = async event => {
  event.preventDefault();
  if (submit.disabled) return;
  const { kind, id } = editing;
  const name = nameInput.value;
  let next: Directory;
  try {
    next = applyEdit(directory, kind === 'breaker'
      ? { kind, id, name, position: position.value, amps: amps.value ? amps.valueAsNumber : null }
      : { kind, id, name, breakerId: assignment.value || null });
  } catch (reason) {
    error.textContent = reason instanceof Error ? reason.message : 'Check your entries.';
    return;
  }
  busy(true);
  error.textContent = '';
  status.textContent = '';
  try {
    directory = await save(directory, next);
  } catch (reason) {
    error.textContent = reason instanceof StaleEdit
      ? 'Not saved. The directory changed in another tab. Reload before editing again.'
      : 'Not saved. Check browser storage and available space, then try again.';
    return;
  } finally {
    busy(false);
  }
  editor.close();
  render();
  status.textContent = 'Saved in this browser.';
  if (id) document.getElementById(id)?.focus();
};

try {
  directory = await load();
  render();
  status.textContent = '';
  addBreaker.disabled = addOutlet.disabled = false;
} catch {
  status.className = 'failure';
  status.textContent = 'Cannot open local data. Check browser storage and reload. Editing is disabled.';
}
