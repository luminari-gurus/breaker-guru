import { panelRoomChoices } from './panel-config.js';
import { setupPanelSettings } from './panel-config-ui.js';
import { setupPanelEditor } from './panel-edit-ui.js';
import { setupPanelPrint } from './print-ui.js';
import { renderPanelLayout } from './panel-layout-ui.js';
import { setupSwitchEditor } from './switch-ui.js';
import { controlLinks, deleteSwitch, previewDeleteSwitch } from './switches.js';
import { circuitView, resolveSelection, type Selection } from './circuits.js';
import { setupPins } from './pins-ui.js';
import { setupSketchEditor } from './sketch-edit-ui.js';
import { setupFloorPlans } from './plan-ui.js';
import { setupBackup } from './backup-ui.js';
import { applyEdit, canBeControlled, deviceKinds, type Confidence, type DeviceKind, type Directory, type Edit } from './model.js';
import { breakerName, byName, confidenceOf, orderedPositions, query, textOrder, type Filters, type Sort } from './query.js';
import { load, save, StaleEdit } from './storage.js';
import { bulkAssign, deleteBreaker, previewBulk, previewDeleteBreaker } from './operations.js';

const element = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!;

const status = element('#status');
const editor = element<HTMLDialogElement>('#editor');
const form = element<HTMLFormElement>('#editor form');
const fields = form.querySelector('fieldset')!;
const nameInput = element<HTMLInputElement>('#name');
const positions = element<HTMLTextAreaElement>('#positions');
const panelLabel = element<HTMLInputElement>('#panel-label');
const amps = element<HTMLInputElement>('#amps');
const poles = element<HTMLInputElement>('#poles');
const floor = element<HTMLSelectElement>('#floor');
const room = element<HTMLSelectElement>('#room');
const kind = element<HTMLSelectElement>('#kind');
const assignment = element<HTMLSelectElement>('#assignment');
const confidence = element<HTMLSelectElement>('#confidence');
const evidence = element<HTMLInputElement>('#evidence');
const error = element('#error');
const cancel = element<HTMLButtonElement>('#cancel');
const submit = element<HTMLButtonElement>('#save');
const filters = element<HTMLFieldSetElement>('#filters');
const layoutToggle = element<HTMLButtonElement>('#panel-layout-toggle');
const layoutView = element('#panel-layout');
const search = element<HTMLInputElement>('#search');
const filterFloor = element<HTMLSelectElement>('#filter-floor');
const filterRoom = element<HTMLSelectElement>('#filter-room');
const filterKind = element<HTMLSelectElement>('#filter-kind');
const filterCircuit = element<HTMLSelectElement>('#filter-circuit');
const filterConfidence = element<HTMLSelectElement>('#filter-confidence');
const sort = element<HTMLSelectElement>('#sort');
const editButtons = ['floor', 'room', 'breaker', 'point'].map(type =>
  element<HTMLButtonElement>('#add-' + type));
const reviewBulk = element<HTMLButtonElement>('#review-bulk');
const clearSelection = element<HTMLButtonElement>('#clear-selection');
const operation = element<HTMLDialogElement>('#operation');
const switchDialog = element<HTMLDialogElement>('#switch-editor');
const printDialog = element<HTMLDialogElement>('#panel-print-preview');
const panelEditor = element<HTMLDialogElement>('#panel-position-editor');
const panelSettings = element<HTMLDialogElement>('#panel-settings');
const viewPanelRoom = element<HTMLButtonElement>('#view-panel-room');
const sketchEditor = element<HTMLDialogElement>('#room-sketch-editor');
const eraseDialog = element<HTMLDialogElement>('#erase-preview');
const operationForm = element<HTMLFormElement>('#operation form');
const confirm = element<HTMLButtonElement>('#operation-confirm');
const stop = element<HTMLButtonElement>('#operation-cancel');
const destination = element<HTMLSelectElement>('#destination');
const operationError = element('#operation-error');
const selected = new Set<string>();
let pending: { type: 'bulk'; ids: string[] } | { type: 'delete'; breakerId: string } |
  { type: 'delete-switch'; id: string } | null = null;
let operating = false;
let operationStale = false;
const editNames = { floor: 'floor', room: 'room', breaker: 'breaker', point: 'device' };
const confidenceOptions = [['inferred', 'Inferred'], ['verified', 'Verified']] as const;

let directory: Directory;
let activeRecord: Selection = null;
let spotlightPin: string | null = null;
let editing: { type: Edit['type']; id?: string };

function text(tag: string, value: string) {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
}

function button(label: string, style: string, action: () => void) {
  const node = document.createElement('button');
  node.type = 'button';
  node.textContent = label;
  node.className = style;
  node.onclick = action;
  return node;
}

function options(select: HTMLSelectElement, values: ReadonlyArray<readonly [string, string]>, value = select.value) {
  select.replaceChildren(...values.map(([id, label]) => new Option(label, id)));
  if (values.some(([id]) => id === value)) select.value = value;
}
const names = <T extends { id: string; name: string }>(items: T[]) =>
  [...items].sort(byName).map(item => [item.id, item.name] as const);
const breakerOptions = () => directory.breakers.map(b => [b.id, breakerName(b)] as const);
const currentPoint = () => directory.points.find(point => point.id === editing.id);

function roomOptions(value: string) {
  options(room, [['', 'No room'], ...names(directory.rooms.filter(r => r.floorId === floor.value))], value);
}

function syncAssignment() {
  const previous = currentPoint()?.assignment;
  const unchanged = Boolean(previous && previous.breakerId === assignment.value);
  element('#evidence-fields').hidden = !unchanged;
  element('#assignment-hint').hidden = unchanged || !assignment.value;
}

function edit(type: Edit['type'], id?: string, initialFloor?: string) {
  editing = { type, id };
  form.reset();
  error.textContent = '';
  element('#editor-title').textContent = (id ? 'Edit ' : 'Add ') + editNames[type];
  element('#breaker-fields').hidden = type !== 'breaker';
  element('#location-fields').hidden = type !== 'room' && type !== 'point';
  element('#point-fields').hidden = type !== 'point';
  element('#moving-floor-note').hidden = true;
  positions.required = type === 'breaker';
  floor.disabled = false;

  if (type === 'breaker') {
    const item = directory.breakers.find(b => b.id === id);
    nameInput.value = item?.name ?? '';
    positions.value = item?.positions.join('\n') ?? '';
    panelLabel.value = item?.panelLabel ?? '';
    amps.value = item?.amps?.toString() ?? '';
    poles.value = item?.poles?.toString() ?? '';
  } else if (type === 'floor') {
    nameInput.value = directory.floors.find(f => f.id === id)?.name ?? '';
  } else if (type === 'room') {
    const item = directory.rooms.find(r => r.id === id);
    nameInput.value = item?.name ?? '';
    options(floor, names(directory.floors), item?.floorId ?? filterFloor.value);
    floor.disabled = Boolean(item);
  } else {
    const item = currentPoint();
    nameInput.value = item?.name ?? '';
    options(floor, names(directory.floors), item?.floorId ?? initialFloor ?? filterFloor.value);
    element('#moving-floor-note').hidden = !item?.placement;
    roomOptions(item?.roomId ?? '');
    options(kind, deviceKinds.map(k => [k, k]), item?.kind ?? 'Outlet');
    options(assignment, [['', 'Unassigned'], ...breakerOptions()], item?.assignment?.breakerId ?? '');
    options(confidence, confidenceOptions, item?.assignment?.confidence ?? 'inferred');
    evidence.value = item?.assignment?.evidence ?? '';
    syncAssignment();
  }
  editor.showModal();
}

floor.onchange = () => { if (editing.type === 'point') roomOptions(''); };
assignment.onchange = syncAssignment;

function row(type: Edit['type'], id: string, name: string) {
  const article = document.createElement('article');
  article.tabIndex = -1;
  article.id = 'record-' + id;
  const header = document.createElement('div');
  header.className = 'row-head';
  const change = button('Edit', 'secondary', () => edit(type, id));
  change.setAttribute('aria-label', 'Edit ' + editNames[type] + ': ' + name);
  const actions = document.createElement('div');
  actions.className = 'breaker-actions';
  actions.append(change);
  if (type === 'breaker') {
    const remove = button('Delete', 'secondary', () => reviewDelete(id));
    remove.setAttribute('aria-label', 'Delete breaker: ' + name);
    actions.append(remove);
  }
  header.append(text('h3', name), actions);
  article.append(header);
  return article;
}

const focusRecord = (id: string) => {
  const target = document.getElementById('record-' + id);
  target?.focus();
  return Boolean(target);
};

function resetFilters() {
  search.value = '';
  for (const select of [filterFloor, filterRoom, filterKind, filterCircuit, filterConfidence]) select.value = '';
  populateFilterRooms();
}

function activeFilters(): Filters {
  return {
    text: search.value, floor: filterFloor.value, room: filterRoom.value, kind: filterKind.value,
    circuit: filterCircuit.value, confidence: filterConfidence.value, sort: sort.value as Sort,
  };
}

function selectRecord(selection: Selection) {
  activeRecord = selection;
  // Activating the explicitly revealed pin (including to edit it) should
  // keep that same filtered-out device displayed and focusable.
  if (selection?.kind !== 'device' || selection.id !== spotlightPin) spotlightPin = null;
  renderSelection();
}

function showDevice(id: string) {
  selectRecord({ kind: 'device', id });
  if (!focusRecord(id)) element('#device-detail').focus();
}

function showOnMap(pointId: string) {
  const point = directory.points.find(item => item.id === pointId);
  if (!point?.placement) return;
  activeRecord = { kind: 'device', id: pointId };
  spotlightPin = pointId;
  planControls.showFloor(point.floorId);
  renderSelection();
  element('#map-viewport').focus();
  const marker = Array.from(element('#map-pins').querySelectorAll<HTMLButtonElement>('button'))
    .find(button => button.dataset.point === pointId);
  marker?.focus();
}

function selectCircuit(id: string) {
  selectRecord({ kind: 'breaker', id });
  focusRecord(id);
}

function link(id: string, name: string, target: 'device' | 'breaker') {
  return button(name, 'link', () => {
    if (target === 'device') showDevice(id);
    else selectCircuit(id);
  });
}

function appendControlDetails(content: HTMLElement, point: Directory['points'][number]) {
  const { controls, controlledBy } = controlLinks(directory, point.id);
  if (point.kind === 'Switch') {
    const details = point.switchDetails;
    content.append(text('p', 'Wiring role: ' + (details?.role ?? 'Unknown')));
    content.append(text('p', 'Control style: ' + (details?.style ?? 'Unknown')));
  }
  const types = point.kind === 'Switch' ? [{ title: 'Controls', rows: controls, action: 'View controlled device' }]
    : canBeControlled(point.kind) ? [{ title: 'Controlled by', rows: controlledBy, action: 'View controlling switch' }]
      : [];
  for (const group of types) {
    const el = document.createElement('div');
    el.className = 'switch-links';
    el.append(text('h4', group.title));
    if (!group.rows.length) el.append(text('p', 'None recorded.'));
    else {
      const list = document.createElement('ul');
      for (const related of group.rows) {
        const item = document.createElement('li');
        const view = button(group.action + ': ' + related.name, 'link', () => {
          selectRecord({ kind: 'device', id: related.id });
          element('#device-detail').focus();
        });
        item.append(view, text('p', related.kind + ' · ' + locationName(related)));
        list.append(item);
      }
      el.append(list);
    }
    content.append(el);
  }
}

function locationName(point: Directory['points'][number]) {
  return [directory.floors.find(floor => floor.id === point.floorId)?.name,
    directory.rooms.find(room => room.id === point.roomId)?.name].filter(Boolean).join(' · ');
}

function renderDetails() {
  const { point } = resolveSelection(directory, activeRecord);
  const detail = element('#device-detail');
  detail.hidden = !point;
  const content = element('#device-detail-content');
  content.replaceChildren();
  if (!point) return;
  element('#device-detail-title').textContent = 'Device details: ' + point.name;
  const related = directory.breakers.find(b => b.id === point.assignment?.breakerId);
  const floor = directory.floors.find(f => f.id === point.floorId)?.name ?? '';
  const room = directory.rooms.find(r => r.id === point.roomId)?.name ?? 'No room';
  content.append(text('p', [point.kind, floor, room].join(' · ')));
  content.append(text('p', confidenceLabel(confidenceOf(point))));
  if (related) content.append(link(related.id, 'View breaker: ' + breakerName(related), 'breaker'));
  if (point.assignment?.evidence) content.append(text('p', 'Assignment evidence: ' + point.assignment.evidence));
  appendControlDetails(content, point);
  const actions = document.createElement('div');
  actions.className = 'inline';
  actions.append(button('Edit selected device', 'secondary', () => edit('point', point.id)));
  if (point.kind === 'Switch') {
    const manage = button('Manage switch controls', 'secondary', () => openSwitchEditor(point.id));
    manage.id = 'manage-switch-controls';
    actions.append(manage, button('Delete selected switch', 'secondary', () => reviewSwitchDelete(point.id)));
  }
  if (point.placement) actions.append(button('Show selected device on map', 'secondary', () => showOnMap(point.id)));
  content.append(actions);
}

function renderSelection() {
  renderBreakers();
  renderPoints();
  renderDetails();
  syncPins();
}

function renderFilteredViews() {
  spotlightPin = null;
  renderPoints();
  syncPins();
}

function renderLocations() {
  const list = element('#location-list');
  list.replaceChildren();
  for (const item of [...directory.floors].sort(byName)) {
    const group = row('floor', item.id, item.name);
    group.classList.add('location-group');
    const rooms = directory.rooms.filter(r => r.floorId === item.id).sort(byName);
    if (!rooms.length) group.append(text('p', 'No rooms recorded'));
    else {
      const ul = document.createElement('ul');
      for (const r of rooms) {
        const li = text('li', r.name);
        li.id = 'record-' + r.id;
        li.tabIndex = -1;
        const change = button('Edit room', 'secondary', () => edit('room', r.id));
        change.setAttribute('aria-label', 'Edit room: ' + r.name + ' on ' + item.name);
        li.append(change);
        ul.append(li);
      }
      group.append(ul);
    }
    list.append(group);
  }
}

function renderBreakers() {
  const roomId = directory.panelSettings?.roomId;
  const label = roomId ? panelRoomChoices(directory).find(room => room.id === roomId)?.label : null;
  const count = directory.panelSettings?.slotCount;
  element('#panel-settings-summary').textContent = label ? 'Panel room: ' + label : 'Panel room unassigned.';
  if (count != null) element('#panel-settings-summary').append(' · ' + count + (count === 1 ? ' configured slot' : ' configured slots'));
  viewPanelRoom.hidden = !label;
  viewPanelRoom.onclick = roomId ? () => { focusRecord(roomId); } : null;
  const breakers = element('#breakers');
  breakers.replaceChildren();
  const { breaker: active } = resolveSelection(directory, activeRecord);
  const order = [...directory.breakers].sort((a, b) =>
    textOrder.compare(orderedPositions(a)[0]!, orderedPositions(b)[0]!) || byName(a, b));
  for (const b of order) {
    const card = row('breaker', b.id, breakerName(b));
    const select = button('Select circuit: ' + breakerName(b), 'secondary', () => selectCircuit(b.id));
    select.setAttribute('aria-pressed', String(active?.id === b.id));
    if (active?.id === b.id) {
      card.classList.add('selected-record');
      card.append(text('p', 'Selected circuit'));
    }
    card.append(select);
    card.append(text('p', (b.amps === null ? 'Rating unknown' : b.amps + ' A') +
      ' · ' + (b.poles === null ? 'Pole count unknown' : b.poles + (b.poles === 1 ? ' pole' : ' poles'))));
    if (b.panelLabel) card.append(text('p', 'Panel label: ' + b.panelLabel));
    const linked = directory.points.filter(point => point.assignment?.breakerId === b.id).sort(byName);
    card.append(text('p', linked.length ? 'Linked devices: ' + linked.length : 'No linked devices'));
    for (const point of linked) {
      const floorName = directory.floors.find(f => f.id === point.floorId)?.name ?? '';
      card.append(link(point.id, point.name + ' · ' + floorName + ' · ' + confidenceLabel(confidenceOf(point)), 'device'));
    }
    breakers.append(card);
  }
  if (!breakers.childElementCount) breakers.append(text('p', 'Add a breaker to start the panel directory.'));
  if (!layoutView.hidden) renderPanelLayout(layoutView, directory, active?.id, selectCircuit);
}

layoutToggle.onclick = () => {
  layoutView.hidden = !layoutView.hidden;
  layoutToggle.setAttribute('aria-expanded', String(!layoutView.hidden));
  layoutToggle.textContent = layoutView.hidden ? 'Show panel layout' : 'Hide panel layout';
  if (!layoutView.hidden) renderPanelLayout(layoutView, directory, resolveSelection(directory, activeRecord).breaker?.id, selectCircuit);
};

function confidenceLabel(value: string) {
  return value !== 'unassigned' ? value === 'verified' ? 'Verified' : 'Inferred' : 'Unassigned';
}

function renderPoints() {
  const points = element('#points');
  points.replaceChildren();
  const rows = query(directory, activeFilters());
  const { point: active } = resolveSelection(directory, activeRecord);
  element('#device-count').textContent = rows.length + ' of ' + directory.points.length + ' devices';
  syncSelection(rows.map(item => item.id));
  if (!rows.length) points.append(text('p', directory.points.length ? 'No devices match these filters.' : 'No devices recorded.'));
  for (const item of rows) {
    const card = row('point', item.id, item.name);
    if (active?.id === item.id) {
      card.classList.add('selected-record');
      card.append(text('p', 'Selected device'));
    }
    const use = button('View details: ' + item.name, 'secondary', () => {
      selectRecord({ kind: 'device', id: item.id });
      element('#device-detail').focus();
    });
    use.setAttribute('aria-pressed', String(active?.id === item.id));
    card.append(use);
    if (item.placement) card.append(button('Show on map: ' + item.name, 'secondary', () => showOnMap(item.id)));
    const floorName = directory.floors.find(f => f.id === item.floorId)?.name ?? '';
    const roomName = directory.rooms.find(r => r.id === item.roomId)?.name ?? 'No room';
    const b = directory.breakers.find(b => b.id === item.assignment?.breakerId);
    card.append(text('p', [item.kind, floorName, roomName].join(' · ')));
    card.append(text('p', confidenceLabel(confidenceOf(item))));
    if (b) card.append(link(b.id, breakerName(b), 'breaker'));
    if (item.assignment?.evidence) card.append(text('p', 'Evidence: ' + item.assignment.evidence));
    const label = document.createElement('label');
    label.className = 'pick';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = selected.has(item.id);
    checkbox.onchange = () => {
      if (checkbox.checked) selected.add(item.id);
      else selected.delete(item.id);
      syncSelection(rows.map(row => row.id));
    };
    label.append(checkbox, 'Select ' + item.name + ' on ' + floorName + ' for bulk assignment');
    card.append(label);
    points.append(card);
  }
}

function syncSelection(visibleIds: readonly string[]) {
  const visible = new Set(visibleIds);
  const hidden = [...selected].filter(id => !visible.has(id)).length;
  element('#selection-count').textContent = selected.size
    ? selected.size + ' selected' + (hidden ? ' · ' + hidden + ' hidden by filters' : '')
    : 'No devices selected';
  reviewBulk.disabled = !selected.size || !directory.breakers.length;
  clearSelection.disabled = !selected.size;
  element('#bulk-help').textContent = directory.breakers.length
    ? 'Filter by unassigned confidence, then select the devices to link.'
    : 'Add a breaker before assigning selected devices.';
}

function locationFor(point: Directory['points'][number]) {
  const floorName = directory.floors.find(f => f.id === point.floorId)?.name ?? '';
  const roomName = directory.rooms.find(r => r.id === point.roomId)?.name;
  return [point.name, floorName, roomName].filter(Boolean).join(' · ');
}

function reviewOperation() {
  if (!pending || operationStale) return;
  const list = element('#operation-preview');
  const explanation = element('#operation-explanation');
  list.replaceChildren();
  operationError.textContent = '';
  element('#destination-field').hidden = pending.type !== 'bulk';
  destination.disabled = pending.type !== 'bulk';
  destination.required = pending.type === 'bulk';
  confirm.classList.toggle('danger', pending.type !== 'bulk');

  if (pending.type === 'bulk') {
    const { points, conflicts } = previewBulk(directory, pending.ids);
    const breaker = directory.breakers.find(b => b.id === destination.value);
    element('#operation-title').textContent = 'Review bulk assignment';
    confirm.textContent = 'Assign devices';
    confirm.disabled = !breaker || Boolean(conflicts.length);
    explanation.textContent = conflicts.length
      ? 'Already assigned devices are marked below. Cancel and deselect them to continue. Nothing will be changed.'
      : points.length + ' devices will be linked as inferred' + (breaker ? ' to ' + breakerName(breaker) : '') + '.';
    for (const point of points) {
      const existing = directory.breakers.find(b => b.id === point.assignment?.breakerId);
      const line = text('li', locationFor(point) + (existing
        ? ' — Already assigned to ' + breakerName(existing) + ' (' + confidenceLabel(confidenceOf(point)) + ')' : ''));
      if (existing) line.className = 'conflict';
      list.append(line);
    }
  } else if (pending.type === 'delete-switch') {
    const { point, controls } = previewDeleteSwitch(directory, pending.id);
    element('#operation-title').textContent = 'Delete switch?';
    explanation.textContent = 'Delete ' + point.name + '? Its control links will be removed. ' +
      'Controlled devices, other switches, and their breaker assignments will stay in the directory.';
    for (const target of controls) list.append(text('li', locationFor(target)));
    confirm.textContent = 'Delete switch';
    confirm.disabled = false;
  } else {
    const { breaker, points } = previewDeleteBreaker(directory, pending.breakerId);
    element('#operation-title').textContent = 'Delete breaker?';
    explanation.textContent = 'Delete ' + breakerName(breaker) + '? ' + (points.length
      ? points.length + ' linked devices will be unassigned and kept. Their confidence and evidence on this circuit will be cleared.'
      : 'No devices are assigned to this breaker.');
    for (const point of points) list.append(text('li', locationFor(point) + ' · ' + confidenceLabel(confidenceOf(point))));
    confirm.textContent = 'Delete breaker';
    confirm.disabled = false;
  }
}

function openOperation() {
  operation.showModal();
  // Opening from a previous, scrolled preview must expose the new decision
  // title and first affected records, not put a confirmation front and center.
  element('#operation-title').focus({ preventScroll: true });
  operation.scrollTop = 0;
}

function reviewDelete(breakerId: string) {
  operationStale = false;
  pending = { type: 'delete', breakerId };
  reviewOperation();
  openOperation();
}

function reviewSwitchDelete(id: string) {
  operationStale = false;
  pending = { type: 'delete-switch', id };
  reviewOperation();
  openOperation();
}

reviewBulk.onclick = () => {
  operationStale = false;
  pending = { type: 'bulk', ids: [...selected] };
  options(destination, [['', 'Choose a breaker'], ...breakerOptions()], '');
  reviewOperation();
  openOperation();
};
clearSelection.onclick = () => { selected.clear(); renderPoints(); filterConfidence.focus(); };
destination.onchange = reviewOperation;
stop.onclick = () => operation.close();
operation.oncancel = event => { if (operating) event.preventDefault(); };
operation.onclose = () => { pending = null; };

operationForm.onsubmit = async event => {
  event.preventDefault();
  if (!pending || confirm.disabled || operating) return;
  const command = pending;
  try {
    const proposed = command.type === 'bulk'
      ? bulkAssign(directory, command.ids, destination.value)
      : command.type === 'delete-switch'
        ? deleteSwitch(directory, command.id)
        : deleteBreaker(directory, command.breakerId);
    operating = stop.disabled = confirm.disabled = destination.disabled = true;
    operationError.textContent = '';
    status.textContent = '';
    directory = await save(directory, proposed);
  } catch (reason) {
    operationError.textContent = reason instanceof StaleEdit
      ? 'Not saved. The directory changed in another tab. Cancel and reload before trying again.'
      : 'Not saved. No changes were applied. Check browser storage and try again.';
    operationStale = reason instanceof StaleEdit;
    confirm.disabled = operationStale;
    return;
  } finally {
    operating = stop.disabled = false;
    destination.disabled = operationStale || command.type !== 'bulk';
  }
  if (command.type === 'bulk') selected.clear();
  if (command.type === 'delete-switch') {
    selected.delete(command.id);
    if (activeRecord?.id === command.id) activeRecord = null;
    if (spotlightPin === command.id) spotlightPin = null;
  }
  operation.close();
  render();
  status.textContent = command.type === 'bulk' ? command.ids.length + ' devices assigned as inferred.'
    : command.type === 'delete-switch' ? 'Switch deleted. Controlled devices kept their own assignments.'
      : 'Breaker deleted. Its former devices are still in the directory.';
  element(command.type === 'bulk' ? '#filter-confidence' : command.type === 'delete-switch' ? '#add-point' : '#add-breaker').focus();
};

function populateFilterRooms() {
  const visible = directory.rooms.filter(r => !filterFloor.value || r.floorId === filterFloor.value);
  options(filterRoom, [['', 'Any room'], ['none', 'No room'],
    ...[...visible].sort(byName).map(r => [r.id,
      r.name + ' · ' + directory.floors.find(f => f.id === r.floorId)?.name] as const)]);
}
function render() {
  options(filterFloor, [['', 'Any floor'], ...names(directory.floors)]);
  populateFilterRooms();
  options(filterCircuit, [['', 'Any circuit'], ['none', 'Unassigned'], ...breakerOptions()]);
  renderLocations();
  renderBreakers();
  renderPoints();
  renderDetails();
  syncBackup();
  planControls.sync();
}

function busy(value: boolean) {
  fields.disabled = cancel.disabled = submit.disabled = value;
  submit.textContent = value ? 'Saving…' : 'Save';
}

const editTypes = ['floor', 'room', 'breaker', 'point'] as const;
editTypes.forEach((type, index) => { editButtons[index]!.onclick = () => edit(type); });
cancel.onclick = () => editor.close();
editor.oncancel = event => { if (submit.disabled) event.preventDefault(); };
search.oninput = renderFilteredViews;
for (const target of [filterFloor, filterRoom, filterKind, filterCircuit, filterConfidence, sort]) {
  target.onchange = () => {
    if (target === filterFloor) populateFilterRooms();
    renderFilteredViews();
  };
}
element('#clear-filters').onclick = () => { resetFilters(); renderFilteredViews(); };

form.onsubmit = async event => {
  event.preventDefault();
  if (submit.disabled) return;
  const { type, id } = editing;
  const name = nameInput.value;
  let next: Directory;
  try {
    let command: Edit;
    switch (type) {
      case 'floor': command = { type, id, name }; break;
      case 'room': command = { type, id, name, floorId: floor.value }; break;
      case 'breaker': command = {
        type, id, name, positions: positions.value.split('\n').map(value => value.trim()).filter(Boolean),
        amps: amps.value ? amps.valueAsNumber : null, poles: poles.value ? poles.valueAsNumber : null,
        panelLabel: panelLabel.value,
      }; break;
      case 'point': command = { type, id, name, floorId: floor.value, roomId: room.value || null,
        kind: kind.value as DeviceKind, breakerId: assignment.value || null,
        confidence: confidence.value as Confidence, evidence: evidence.value }; break;
    }
    next = applyEdit(directory, command);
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
  if (id && !focusRecord(id)) element('#add-' + type).focus();
};

const enablePanelPrint = setupPanelPrint(() => directory);
const enablePanelSettings = setupPanelSettings(() => directory, next => {
  directory = next;
  render();
  status.textContent = 'Main panel settings saved in this browser.';
});
const enablePanelEditor = setupPanelEditor(
  () => directory,
  () => resolveSelection(directory, activeRecord).breaker?.id,
  next => {
    directory = next;
    render();
    status.textContent = 'Panel positions saved in this browser.';
  },
);

const openSwitchEditor = setupSwitchEditor(() => directory, next => {
  directory = next;
  render();
  status.textContent = 'Switch controls saved in this browser.';
}, id => {
  if (activeRecord?.kind === 'device' && activeRecord.id === id) {
    element<HTMLButtonElement>('#manage-switch-controls')?.focus();
  }
});

const syncBackup = setupBackup(() => directory, next => {
  pinControls.resetWorkspace();
  directory = next;
  selected.clear();
  activeRecord = null;
  spotlightPin = null;
  resetFilters();
  status.textContent = '';
  render();
}, () => !editor.open && !operation.open && !switchDialog.open && !printDialog.open && !panelEditor.open && !panelSettings.open && !sketchEditor.open && !element<HTMLDialogElement>('#plan-preview').open);

const pinControls = setupPins(() => directory, next => {
  directory = next;
  render();
}, (id, floorId) => edit('point', id, floorId),
  floorId => circuitView(directory, activeRecord, activeFilters(), floorId),
  (id, focusDetail) => {
    selectRecord({ kind: 'device', id });
    if (focusDetail) element('#device-detail').focus();
  },
  () => spotlightPin,
  id => { planControls.showFloor(id); element('#plan-floor').focus(); },
  () => selectRecord(null),
);

const syncPins = pinControls.sync;

const openSketchEditor = setupSketchEditor(() => directory, next => {
  directory = next;
  render();
  element('#plan-status').textContent = 'Room sketch saved in this browser.';
});

const planControls = setupFloorPlans(() => directory, next => {
  directory = next;
  render();
}, () => !editor.open && !operation.open && !switchDialog.open && !printDialog.open && !panelEditor.open && !panelSettings.open && !sketchEditor.open && !eraseDialog.open && !element<HTMLDialogElement>('#restore-preview').open, syncPins, openSketchEditor);

try {
  directory = await load();
  options(filterKind, [['', 'Any type'], ...deviceKinds.map(k => [k, k] as const)]);
  options(filterConfidence, [['', 'Any confidence'], ...confidenceOptions, ['unassigned', 'Unassigned']]);
  render();
  status.textContent = '';
  for (const control of [...editButtons, filters, layoutToggle]) control.disabled = false;
  enablePanelPrint();
  enablePanelEditor();
  enablePanelSettings();
} catch {
  status.className = 'failure';
  status.textContent = 'Cannot open local data. Close any other directory tabs, check browser storage and reload. Editing is disabled.';
}
