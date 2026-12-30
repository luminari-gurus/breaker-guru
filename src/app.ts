import { updateLiveText } from './live-text.js';
import {
  deviceLabels, floorChoices, floorLabels, localRoomLabels, locationLabel,
  roomActionLabels, roomChoices, stableByName, unassignedRoomLabel,
} from './labels.js';
import { panelRoomChoices } from './panel-config.js';
import { setupPanelSettings } from './panel-config-ui.js';
import { setupPanelEditor } from './panel-edit-ui.js';
import { setupPanelPrint } from './print-ui.js';
import { focusPanelSlot, renderPanelLayout } from './panel-layout-ui.js';
import { setupSwitchEditor } from './switch-ui.js';
import { setupVerify } from './verify-ui.js';
import { controlLinks, deleteSwitch, previewDeleteSwitch } from './switches.js';
import { circuitView, resolveSelection, toggleCircuitSelection, type Selection } from './circuits.js';
import { setupPins } from './pins-ui.js';
import { setupSketchEditor } from './sketch-edit-ui.js';
import { setupSketchScale } from './sketch-scale-ui.js';
import { setupFloorPlans } from './plan-ui.js';
import { setupBackup } from './backup-ui.js';
import { floorsFromTop, nextLevel, renderHouse } from './house-overview.js';
import { applyEdit, applyPointInNewRoom, canBeControlled, deviceKinds, floorLevel, removeFloorPlan, type Breaker, type Confidence, type DeviceKind, type Directory, type Edit } from './model.js';
import { breakerName, byBreakerPosition, confidenceOf, query, textOrder, type Filters, type Sort } from './query.js';
import { roomSummaries, roomSummaryText } from './room-summary.js';
import { onRevision, staleTracker } from './revision-notice.js';
import { InvalidEdit, load, saveEdit, StaleEdit } from './storage.js';
import {
  bulkAssign, deleteBreaker, deleteDevice, deleteFloor, deleteRoom, previewBulk, previewClearedEvidence,
  previewDeleteBreaker, previewDeleteDevice, previewDeleteFloor, previewDeleteRoom, previewRemoveFloorPlan,
} from './operations.js';

const element = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!;

const status = element('#status');
const editor = element<HTMLDialogElement>('#editor');
const form = element<HTMLFormElement>('#editor form');
const fields = form.querySelector('fieldset')!;
const nameInput = element<HTMLInputElement>('#name');
const levelInput = element<HTMLInputElement>('#floor-level');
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
const submitAnother = element<HTMLButtonElement>('#save-another');
const editorStatus = element('#editor-status');
const newRoomName = element<HTMLInputElement>('#new-room-name');
// Record IDs are always trimmed, so this can never match a real room.
const newRoomChoice = ' new';
const filters = element<HTMLFieldSetElement>('#filters');
const filterOptions = element<HTMLDetailsElement>('#filter-options');
const filterSummary = element('#filter-summary');
const clearFilters = element<HTMLButtonElement>('#clear-filters');
const stickyTop = element('.sticky-top');
const bulkActions = element('#bulk-actions');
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
const floorUp = element<HTMLButtonElement>('#floor-up');
const floorDown = element<HTMLButtonElement>('#floor-down');
const reviewBulk = element<HTMLButtonElement>('#review-bulk');
const clearSelection = element<HTMLButtonElement>('#clear-selection');
const operation = element<HTMLDialogElement>('#operation');
const switchDialog = element<HTMLDialogElement>('#switch-editor');
const verifyDialog = element<HTMLDialogElement>('#verify-editor');
const printDialog = element<HTMLDialogElement>('#panel-print-preview');
const panelEditor = element<HTMLDialogElement>('#panel-position-editor');
const panelSettings = element<HTMLDialogElement>('#panel-settings');
const panelOnMap = element<HTMLButtonElement>('#panel-on-map');
const viewPanelRoom = element<HTMLButtonElement>('#view-panel-room');
const sketchEditor = element<HTMLDialogElement>('#room-sketch-editor');
const scaleEditor = element<HTMLDialogElement>('#sketch-scale-editor');
const eraseDialog = element<HTMLDialogElement>('#erase-preview');
const operationForm = element<HTMLFormElement>('#operation form');
const confirm = element<HTMLButtonElement>('#operation-confirm');
const stop = element<HTMLButtonElement>('#operation-cancel');
const destination = element<HTMLSelectElement>('#destination');
const operationError = element('#operation-error');
const selected = new Set<string>();
// Breaker cards whose long device list is open, so a re-render keeps them open.
const expandedBreakers = new Set<string>();
const maxOpenLinks = 6;
let pending:
  | { type: 'bulk'; ids: string[] }
  | { type: 'delete'; breakerId: string }
  | { type: 'delete-switch'; id: string }
  | { type: 'delete-device'; id: string }
  | { type: 'delete-room'; roomId: string }
  | { type: 'delete-floor'; floorId: string }
  | { type: 'remove-plan'; floorId: string }
  | null = null;
let operating = false;
let operationStale = false;
const editNames = { floor: 'floor', room: 'room', breaker: 'breaker', point: 'device' };
const confidenceOptions = [['inferred', 'Inferred'], ['verified', 'Verified']] as const;

let directory: Directory;
const revisions = staleTracker();
let activeRecord: Selection = null;
let spotlightPin: string | null = null;
// Verifying removes the button that opened the dialog, so focus returns to its container.
let verifiedFocus: 'card' | 'detail' = 'card';
let editing: { type: Edit['type']; id?: string; fromMap: boolean };
// The layout slot a new breaker is being added from, so focus can return to it.
let addingAtSlot: number | null = null;
// Where the last new device was saved. Kept in memory only, so a reload forgets it.
// A restored or erased workspace forgets it too: the replacement can reuse an ID
// for a different record, and the room walk should start from the new records.
let lastLocation: { floorId: string; roomId: string } | null = null;

function text(tag: string, value: string) {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
}

function emptyNote(value: string) {
  const note = text('p', value);
  note.className = 'empty';
  return note;
}

function button(label: string, style: string, action: () => void) {
  const node = document.createElement('button');
  node.type = 'button';
  node.textContent = label;
  node.className = style;
  node.onclick = action;
  return node;
}

/** Shows a short label but names the record for assistive tech, so rows stay scannable. */
function namedButton(label: string, name: string, action: () => void) {
  const node = button(label, 'secondary', action);
  node.setAttribute('aria-label', label + ': ' + name);
  return node;
}

function confidenceBadge(value: Confidence | 'unassigned') {
  const badge = text('span', confidenceLabel(value));
  badge.className = 'badge badge-' + value;
  return badge;
}

function options(select: HTMLSelectElement, values: ReadonlyArray<readonly [string, string]>, value = select.value) {
  select.replaceChildren(...values.map(([id, label]) => new Option(label, id)));
  if (values.some(([id]) => id === value)) select.value = value;
}
const floorOptionPairs = (reserved: readonly string[] = []) =>
  floorChoices(directory, reserved).map(choice => [choice.id, choice.label] as const);
const breakerOptions = () => [...directory.breakers].sort(byBreakerPosition).map(b => [b.id, breakerName(b)] as const);
const currentPoint = () => directory.points.find(point => point.id === editing.id);

function roomOptions(value: string) {
  options(room, [
    ['', unassignedRoomLabel],
    ...roomChoices(directory, { floorId: floor.value, reserved: [unassignedRoomLabel] })
      .map(choice => [choice.id, choice.label] as const),
    [newRoomChoice, 'New room…'],
  ], value);
  syncNewRoom();
}

function syncNewRoom() {
  const adding = editing.type === 'point' && room.value === newRoomChoice;
  element('#new-room-fields').hidden = !adding;
  // A hidden required field would block saving.
  newRoomName.disabled = !adding;
}

function syncAssignment() {
  const previous = currentPoint()?.assignment;
  const unchanged = Boolean(previous && previous.breakerId === assignment.value);
  element('#evidence-fields').hidden = !unchanged;
  element('#assignment-hint').hidden = unchanged || !assignment.value;
  const warning = element('#evidence-warning');
  const loss = previewClearedEvidence(directory, editing.id, assignment.value || null);
  warning.hidden = !loss;
  warning.textContent = loss
    ? (assignment.value
      ? 'Saving will clear the ' + loss.cleared.join(' and ') + ' recorded on ' + evidenceLossName(loss) + '.'
      : 'Saving as unassigned will clear the ' + loss.cleared.join(' and ') + ' recorded on ' + evidenceLossName(loss) + '.') +
      ' Switch back before saving to keep ' + (loss.cleared.length > 1 ? 'them' : 'it') + '.'
    : '';
}

function evidenceLossName(loss: { breaker: Breaker | null }) {
  return loss.breaker ? breakerName(loss.breaker) : 'the previous breaker';
}

function edit(type: Edit['type'], id?: string, initialFloor?: string) {
  editing = { type, id, fromMap: initialFloor !== undefined };
  addingAtSlot = null;
  form.reset();
  error.textContent = editorStatus.textContent = '';
  element('#evidence-warning').hidden = true;
  element('#evidence-warning').textContent = '';
  submitAnother.hidden = type !== 'point' || Boolean(id);
  element('#editor-title').textContent = (id ? 'Edit ' : 'Add ') + editNames[type];
  element('#breaker-fields').hidden = type !== 'breaker';
  element('#floor-fields').hidden = type !== 'floor';
  levelInput.disabled = type !== 'floor';
  element('#location-fields').hidden = type !== 'room' && type !== 'point';
  element('#point-fields').hidden = type !== 'point';
  element('#moving-floor-note').hidden = true;
  newRoomName.disabled = true;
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
    const item = directory.floors.find(f => f.id === id);
    nameInput.value = item?.name ?? '';
    levelInput.value = String(item ? floorLevel(item) : nextLevel(directory.floors));
  } else if (type === 'room') {
    const item = directory.rooms.find(r => r.id === id);
    nameInput.value = item?.name ?? '';
    options(floor, floorOptionPairs(), item?.floorId ?? planControls.currentFloor());
    floor.disabled = Boolean(item);
  } else {
    const item = currentPoint();
    nameInput.value = item?.name ?? '';
    options(floor, floorOptionPairs(), item?.floorId ?? initialFloor ?? lastLocation?.floorId ?? (filterFloor.value || planControls.currentFloor()));
    element('#moving-floor-note').hidden = !item?.placement;
    roomOptions(item ? item.roomId ?? '' : lastLocation?.roomId ?? '');
    options(kind, deviceKinds.map(k => [k, k]), item?.kind ?? 'Outlet');
    options(assignment, [['', 'Unassigned'], ...breakerOptions()], item?.assignment?.breakerId ?? '');
    options(confidence, confidenceOptions, item?.assignment?.confidence ?? 'inferred');
    evidence.value = item?.assignment?.evidence ?? '';
    syncAssignment();
  }
  if (!editor.open) editor.showModal();
}

floor.onchange = () => {
  // A new room is not on any floor yet, so it follows the chosen floor.
  if (editing.type === 'point') roomOptions(room.value === newRoomChoice ? newRoomChoice : '');
};
room.onchange = syncNewRoom;
assignment.onchange = syncAssignment;

function row(
  type: Edit['type'],
  id: string,
  name: string,
  removeAction?: { label: string; disabled?: boolean; run: () => void },
  actionName = name,
) {
  const article = document.createElement('article');
  article.tabIndex = -1;
  article.id = 'record-' + id;
  const header = document.createElement('div');
  header.className = 'row-head';
  const change = button('Edit', 'secondary', () => edit(type, id));
  change.setAttribute('aria-label', 'Edit ' + editNames[type] + ': ' + actionName);
  const actions = document.createElement('div');
  actions.className = 'breaker-actions';
  actions.append(change);
  if (removeAction) {
    const remove = button('Delete', 'secondary', removeAction.run);
    remove.setAttribute('aria-label', removeAction.label);
    remove.disabled = Boolean(removeAction.disabled);
    actions.append(remove);
  }
  header.append(text('h3', name), actions);
  article.append(header);
  return article;
}

/**
 * Changes the current floor from outside the map. The map shares that floor, so this
 * refuses while a pin edit, pin save, or image import there would be interrupted.
 */
function chooseFloor(id: string) {
  if (id === planControls.currentFloor()) return true;
  const use = planControls.floorInUse();
  if (!use) {
    planControls.showFloor(id);
    return true;
  }
  if (use === 'editing') {
    element('#map-status').textContent = 'Finish or cancel the pin edit before changing floors.';
    element('#placement-editor').scrollIntoView({ block: 'start' });
    element('#cancel-location').focus({ preventScroll: true });
  } else {
    status.textContent = use === 'saving' ? 'Wait for the pin to finish saving, then change floors.'
      : 'Wait for the floor-plan image to finish processing, then change floors.';
  }
  return false;
}

const focusRecord = (id: string) => {
  // Only the current floor's details are on the page, so bring a floor or room into view first.
  const floorId = directory.floors.some(item => item.id === id) ? id : directory.rooms.find(item => item.id === id)?.floorId;
  if (floorId && !chooseFloor(floorId)) return false;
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

/** Filters that narrow the list, not the search text or the sort order. */
const activeFilterCount = () =>
  [filterFloor, filterRoom, filterKind, filterCircuit, filterConfidence].filter(select => select.value).length;

// The filter fields cannot take focus while they are collapsed.
const focusFilters = () => (filterOptions.open ? filterConfidence : filterSummary).focus();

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

function restoreCircuitButton(selector: string) {
  document.querySelector<HTMLButtonElement>(selector)?.focus();
}

function toggleCircuitFromCard(id: string) {
  selectRecord(toggleCircuitSelection(directory, activeRecord, id));
  restoreCircuitButton('#record-' + CSS.escape(id) + ' [data-select-circuit]');
}

function toggleCircuitFromLayout(id: string, layoutKey: string) {
  selectRecord(toggleCircuitSelection(directory, activeRecord, id));
  restoreCircuitButton('#panel-layout [data-layout-key="' + CSS.escape(layoutKey) + '"]');
}

function link(id: string, name: string, target: 'device' | 'breaker') {
  return button(name, 'link', () => {
    if (target === 'device') showDevice(id);
    else selectCircuit(id);
  });
}

function appendControlDetails(content: HTMLElement, point: Directory['points'][number], labels: ReturnType<typeof deviceLabels>) {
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
      const ordered = [...group.rows].sort((a, b) =>
        textOrder.compare(labels.get(a.id)?.label ?? a.name, labels.get(b.id)?.label ?? b.name) || stableByName(a, b));
      for (const related of ordered) {
        const info = labels.get(related.id);
        const item = document.createElement('li');
        const view = button(group.action + ': ' + (info?.label ?? related.name), 'link', () => {
          selectRecord({ kind: 'device', id: related.id });
          element('#device-detail').focus();
        });
        item.append(view, text('p', related.kind + ' · ' + (info?.location ?? locationLabel(directory, related.floorId, related.roomId))));
        list.append(item);
      }
      el.append(list);
    }
    content.append(el);
  }
}

/** Keeps the details beside the card they describe, or above the list when filters hide that card. */
function placeDetails(content: HTMLElement) {
  const { point } = resolveSelection(directory, activeRecord);
  const card = point && document.getElementById('record-' + point.id);
  if (card) card.after(content);
  else element('#points').before(content);
}

function renderDetails() {
  const { point } = resolveSelection(directory, activeRecord);
  const detail = element('#device-detail');
  detail.hidden = !point;
  const content = element('#device-detail-content');
  content.replaceChildren();
  if (!point) return;
  const labels = deviceLabels(directory);
  const info = labels.get(point.id);
  element('#device-detail-title').textContent = 'Device details: ' + (info?.shortName ?? point.name);
  const related = directory.breakers.find(b => b.id === point.assignment?.breakerId);
  content.append(text('p', [point.kind, info?.location ?? locationLabel(directory, point.floorId, point.roomId)].join(' · ')));
  content.append(confidenceBadge(confidenceOf(point)));
  if (related) content.append(link(related.id, 'View breaker: ' + breakerName(related), 'breaker'));
  if (point.assignment?.evidence) content.append(text('p', 'Assignment evidence: ' + point.assignment.evidence));
  appendControlDetails(content, point, labels);
  const actions = document.createElement('div');
  actions.className = 'inline';
  actions.append(button('Edit selected device', 'secondary', () => edit('point', point.id)));
  if (confidenceOf(point) === 'inferred') {
    actions.append(button('Mark selected device verified…', 'secondary', () => {
      verifiedFocus = 'detail';
      openVerify(point.id);
    }));
  }
  if (point.kind === 'Switch') {
    const manage = button('Manage switch controls', 'secondary', () => openSwitchEditor(point.id));
    manage.id = 'manage-switch-controls';
    actions.append(manage, button('Delete selected switch', 'secondary', () => reviewSwitchDelete(point.id)));
  } else {
    if (canBeControlled(point.kind)) {
      const manage = button('Manage controlling switches', 'secondary', () => openSwitchEditor(point.id));
      manage.id = 'manage-switch-controls';
      actions.append(manage);
    }
    actions.append(button('Delete selected device', 'secondary', () => reviewDeviceDelete(point.id)));
  }
  if (point.placement) actions.append(button('Show selected device on map', 'secondary', () => showOnMap(point.id)));
  actions.append(button('Close details', 'secondary', () => {
    selectRecord(null);
    if (!focusRecord(point.id)) search.focus();
  }));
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

function viewRoomDevices(roomId: string, floorId: string) {
  search.value = '';
  filterKind.value = '';
  filterCircuit.value = '';
  filterConfidence.value = '';
  filterFloor.value = floorId;
  populateFilterRooms();
  filterRoom.value = roomId;
  // Choosing a different floor to view is a newer cue than where the last device went.
  if (filterFloor.value && filterFloor.value !== lastLocation?.floorId) lastLocation = null;
  filterOptions.open = true;
  renderFilteredViews();
  filterRoom.focus();
}

function viewRoomMap(floorId: string) {
  planControls.showFloor(floorId);
  const explore = element('#map-explore');
  if (!explore.hidden) element('#map-viewport').focus();
  else element<HTMLSelectElement>('#plan-floor').focus();
}

/** Moves the current floor one place in the stack. Floors sharing a level still take one step each. */
function stepFloor(step: 1 | -1) {
  const order = floorsFromTop(directory.floors);
  const next = order[order.findIndex(item => item.id === planControls.currentFloor()) + step];
  if (!next) return;
  if (!chooseFloor(next.id)) return;
  // A button that is disabled at the end of the stack cannot keep focus.
  const [used, other] = step < 0 ? [floorUp, floorDown] : [floorDown, floorUp];
  (used.disabled ? other : used).focus();
}
floorUp.onclick = () => stepFloor(-1);
floorDown.onclick = () => stepFloor(1);

function renderLocations() {
  const currentId = planControls.currentFloor();
  renderHouse(element('#house-floors'), directory, floorLabels(directory), currentId, id => {
    if (!chooseFloor(id)) return;
    // Rendering replaced the button that was pressed.
    document.querySelector<HTMLButtonElement>('#house-floors [data-floor="' + CSS.escape(id) + '"]')?.focus();
  });
  const order = floorsFromTop(directory.floors);
  floorUp.disabled = order[0]?.id === currentId;
  floorDown.disabled = order.at(-1)?.id === currentId;
  const list = element('#location-list');
  list.replaceChildren();
  const canDeleteFloor = directory.floors.length > 1;
  const floorsById = floorLabels(directory);
  const roomsById = localRoomLabels(directory);
  const roomActionsById = roomActionLabels(directory);
  const summaries = roomSummaries(directory);
  const breakersById = new Map(directory.breakers.map(breaker => [breaker.id, breaker]));
  for (const item of directory.floors.filter(record => record.id === currentId)) {
    const floorLabel = floorsById.get(item.id) ?? item.name;
    const group = row('floor', item.id, floorLabel, {
      label: 'Delete floor: ' + floorLabel,
      disabled: !canDeleteFloor,
      run: () => reviewFloorDelete(item.id),
    });
    group.classList.add('location-group');
    group.append(text('p', 'Level ' + floorLevel(item)));
    const rooms = directory.rooms.filter(r => r.floorId === item.id).sort(stableByName);
    if (!rooms.length) group.append(text('p', 'No rooms recorded'));
    else {
      const ul = document.createElement('ul');
      for (const r of rooms) {
        const li = document.createElement('li');
        const roomLabel = roomsById.get(r.id) ?? r.name;
        const actionLabel = roomActionsById.get(r.id) ?? (roomLabel + ' on ' + floorLabel);
        const summary = summaries.get(r.id);
        li.id = 'record-' + r.id;
        li.tabIndex = -1;
        const head = document.createElement('div');
        head.className = 'room-head';
        head.append(text('span', roomLabel));
        if (summary?.panelRoom) {
          const badge = text('span', 'Main panel');
          badge.className = 'badge badge-panel-room';
          head.append(badge);
        }
        li.append(head);
        if (summary) {
          li.append(text('p', roomSummaryText(summary)));
          if (summary.circuits.length) {
            const circuits = document.createElement('div');
            circuits.className = 'room-circuits';
            for (const circuit of summary.circuits) {
              const breaker = breakersById.get(circuit.breakerId);
              if (!breaker) continue;
              const circuitLink = link(breaker.id, breakerName(breaker), 'breaker');
              circuitLink.setAttribute('aria-label', 'View circuit: ' + breakerName(breaker) + ' for ' + actionLabel);
              circuits.append(circuitLink);
            }
            li.append(circuits);
          }
        }
        const lookup = document.createElement('div');
        lookup.className = 'inline room-lookup';
        const devices = namedButton('View devices', actionLabel, () => viewRoomDevices(r.id, r.floorId));
        const map = namedButton('View map', actionLabel, () => viewRoomMap(r.floorId));
        lookup.append(devices, map);
        const change = button('Edit', 'secondary', () => edit('room', r.id));
        change.setAttribute('aria-label', 'Edit room: ' + actionLabel);
        const remove = button('Delete', 'secondary', () => reviewRoomDelete(r.id));
        remove.setAttribute('aria-label', 'Delete room: ' + actionLabel);
        const actions = document.createElement('div');
        actions.className = 'breaker-actions';
        actions.append(change, remove);
        li.append(lookup, actions);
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
  panelOnMap.hidden = !label;
  panelOnMap.textContent = directory.panelSettings?.placement ? 'Show panel on map' : 'Place panel on map';
  const breakers = element('#breakers');
  breakers.replaceChildren();
  const { breaker: active } = resolveSelection(directory, activeRecord);
  const labels = deviceLabels(directory);
  const order = [...directory.breakers].sort(byBreakerPosition);
  for (const b of order) {
    const card = row('breaker', b.id, breakerName(b), {
      label: 'Delete breaker: ' + breakerName(b),
      run: () => reviewDelete(b.id),
    });
    const select = namedButton('Select circuit', breakerName(b), () => toggleCircuitFromCard(b.id));
    select.dataset.selectCircuit = b.id;
    select.setAttribute('aria-pressed', String(active?.id === b.id));
    if (active?.id === b.id) {
      card.classList.add('selected-record');
      card.append(text('p', 'Selected circuit'));
    }
    card.append(text('p', (b.amps === null ? 'Rating unknown' : b.amps + ' A') +
      ' · ' + (b.poles === null ? 'Pole count unknown' : b.poles + (b.poles === 1 ? ' pole' : ' poles'))));
    if (b.panelLabel) card.append(text('p', 'Panel label: ' + b.panelLabel));
    const linked = directory.points.filter(point => point.assignment?.breakerId === b.id)
      .sort((a, b) => textOrder.compare(labels.get(a.id)?.label ?? a.name, labels.get(b.id)?.label ?? b.name) || stableByName(a, b));
    const count = linked.length ? 'Linked devices: ' + linked.length : 'No linked devices';
    let links: HTMLElement = card;
    if (linked.length > maxOpenLinks) {
      const group = document.createElement('details');
      group.open = expandedBreakers.has(b.id);
      group.ontoggle = () => {
        if (group.open) expandedBreakers.add(b.id);
        else expandedBreakers.delete(b.id);
      };
      group.append(text('summary', count));
      card.append(group);
      links = group;
    } else card.append(text('p', count));
    for (const point of linked) {
      const deviceLabel = labels.get(point.id)?.label ?? point.name;
      links.append(link(point.id, deviceLabel + ' · ' + confidenceLabel(confidenceOf(point)), 'device'));
    }
    card.append(select);
    breakers.append(card);
  }
  if (!breakers.childElementCount) breakers.append(emptyNote('Add a breaker to start the panel directory.'));
  renderLayout();
}

function renderLayout() {
  if (layoutView.hidden) return;
  renderPanelLayout(layoutView, directory, resolveSelection(directory, activeRecord).breaker?.id, toggleCircuitFromLayout,
    request => panelPositions.open(request));
}

layoutToggle.onclick = () => {
  layoutView.hidden = !layoutView.hidden;
  layoutToggle.setAttribute('aria-expanded', String(!layoutView.hidden));
  layoutToggle.textContent = layoutView.hidden ? 'Show panel layout' : 'Hide panel layout';
  renderLayout();
};

function confidenceLabel(value: Confidence | 'unassigned') {
  return value !== 'unassigned' ? value === 'verified' ? 'Verified' : 'Inferred' : 'Unassigned';
}

function renderPoints() {
  const points = element('#points');
  const detail = element('#device-detail');
  // Move the details out first so that replacing the rows does not discard them.
  points.before(detail);
  points.replaceChildren();
  const rows = query(directory, activeFilters());
  const labels = deviceLabels(directory);
  const { point: active } = resolveSelection(directory, activeRecord);
  updateLiveText(element('#device-count'), rows.length + ' of ' + directory.points.length + ' devices');
  const filterCount = activeFilterCount();
  filterSummary.textContent = 'Filters and sorting' + (filterCount ? ' · ' + filterCount + ' active' : '');
  clearFilters.hidden = !filterCount && !search.value.trim();
  if (!rows.length) points.append(emptyNote(directory.points.length ? 'No devices match these filters.' : 'No devices recorded.'));
  for (const item of rows) {
    const info = labels.get(item.id);
    const deviceLabel = info?.label ?? item.name;
    const shortName = info?.shortName ?? item.name;
    const location = info?.location ?? locationLabel(directory, item.floorId, item.roomId);
    const card = row('point', item.id, shortName, item.kind === 'Switch'
      ? { label: 'Delete switch: ' + deviceLabel, run: () => reviewSwitchDelete(item.id) }
      : { label: 'Delete device: ' + deviceLabel, run: () => reviewDeviceDelete(item.id) }, deviceLabel);
    if (active?.id === item.id) {
      card.classList.add('selected-record');
      card.append(text('p', 'Selected device'));
    }
    const use = namedButton('View details', deviceLabel, () => {
      selectRecord({ kind: 'device', id: item.id });
      element('#device-detail').focus();
    });
    use.setAttribute('aria-pressed', String(active?.id === item.id));
    const actions = document.createElement('div');
    actions.className = 'inline card-actions';
    actions.append(use);
    if (item.placement) actions.append(namedButton('Show on map', deviceLabel, () => showOnMap(item.id)));
    const b = directory.breakers.find(b => b.id === item.assignment?.breakerId);
    card.append(text('p', [item.kind, location].join(' · ')));
    const circuit = document.createElement('div');
    circuit.className = 'card-circuit';
    circuit.append(confidenceBadge(confidenceOf(item)));
    if (b) circuit.append(link(b.id, breakerName(b), 'breaker'));
    card.append(circuit);
    if (item.kind === 'Switch') {
      const targets = item.switchDetails?.targets ?? [];
      const names = targets.slice(0, 2).map(id => labels.get(id)?.label).join(', ');
      card.append(text('p', 'Recorded controls: ' + (targets.length
        ? targets.length + ' — ' + names + (targets.length > 2 ? ' and ' + (targets.length - 2) + ' more' : '')
        : 'None recorded.')));
    }
    if (item.assignment?.evidence) card.append(text('p', 'Evidence: ' + item.assignment.evidence));
    if (confidenceOf(item) === 'inferred') {
      const verify = button('Mark verified…', 'secondary', () => {
        verifiedFocus = 'card';
        openVerify(item.id);
      });
      verify.setAttribute('aria-label', 'Mark verified: ' + deviceLabel);
      actions.append(verify);
    }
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
    checkbox.setAttribute('aria-label', 'Select ' + deviceLabel + ' for bulk assignment');
    label.append(checkbox, 'Select');
    actions.append(label);
    card.append(actions);
    points.append(card);
  }
  placeDetails(detail);
  // Measures the page, so it must follow the rows: an empty list would clamp the scroll position.
  syncSelection(rows.map(item => item.id));
}

/** Scroll offsets follow the real height of the bars that cover the top of the page. */
function syncStickyHeights() {
  const { style } = document.documentElement;
  style.setProperty('--sticky-height', stickyTop.offsetHeight + 'px');
  style.setProperty('--bulk-height', (selected.size ? bulkActions.offsetHeight : 0) + 'px');
}

function syncSelection(visibleIds: readonly string[]) {
  const visible = new Set(visibleIds);
  const hidden = [...selected].filter(id => !visible.has(id)).length;
  updateLiveText(element('#selection-count'), selected.size
    ? selected.size + ' selected' + (hidden ? ' · ' + hidden + ' hidden by filters' : '') +
      (directory.breakers.length ? '' : ' · Add a breaker before assigning them')
    : 'No devices selected');
  bulkActions.classList.toggle('active', selected.size > 0);
  bulkActions.hidden = !directory.points.length;
  syncStickyHeights();
  reviewBulk.disabled = !selected.size || !directory.breakers.length;
  clearSelection.disabled = !selected.size;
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
  const labels = deviceLabels(directory);
  const floorsById = floorLabels(directory);
  const roomsById = localRoomLabels(directory);
  const roomActionsById = roomActionLabels(directory);
  const locationFor = (point: Directory['points'][number]) => labels.get(point.id)?.label ?? point.name;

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
    explanation.textContent = 'Delete ' + locationFor(point) + '? Its control links will be removed. ' +
      'Controlled devices, other switches, and their breaker assignments will stay in the directory.';
    for (const target of controls) list.append(text('li', locationFor(target)));
    confirm.textContent = 'Delete switch';
    confirm.disabled = false;
  } else if (pending.type === 'delete-device') {
    const { point, breaker, controlledBy } = previewDeleteDevice(directory, pending.id);
    element('#operation-title').textContent = 'Delete device?';
    const notes: string[] = ['Delete ' + locationFor(point) + '? This removes the device from the directory.'];
    if (controlledBy.length) {
      notes.push(controlledBy.length + (controlledBy.length === 1
        ? ' controlling switch will have this link removed.' : ' controlling switches will have this link removed.'));
    }
    if (point.placement) notes.push('Its map pin will also be removed.');
    if (breaker) notes.push('Breaker ' + breakerName(breaker) + ' will stay in the directory.');
    explanation.textContent = notes.join(' ');
    for (const sw of controlledBy) list.append(text('li', 'Switch link removed: ' + locationFor(sw)));
    confirm.textContent = 'Delete device';
    confirm.disabled = false;
  } else if (pending.type === 'delete-room') {
    const { room: targetRoom, floor: targetFloor, points, hasSketchRect, blocksPanel } = previewDeleteRoom(directory, pending.roomId);
    const roomOnFloor = roomActionsById.get(targetRoom.id) ?? (targetRoom.name + ' on ' + targetFloor.name);
    const floorLabel = floorsById.get(targetFloor.id) ?? targetFloor.name;
    element('#operation-title').textContent = 'Delete room?';
    if (blocksPanel) {
      explanation.textContent = 'Cannot delete ' + roomOnFloor +
        ' while the main panel is assigned to this room. Use Configure main panel to unassign or move the panel first.';
      const blocker = text('li', 'Main panel is assigned to this room.');
      blocker.className = 'conflict';
      list.append(blocker);
      confirm.textContent = 'Delete room';
      confirm.disabled = true;
    } else {
      const notes: string[] = ['Delete ' + roomOnFloor + '?'];
      notes.push(points.length
        ? points.length + (points.length === 1 ? ' device will stay in the directory with No room.' : ' devices will stay in the directory with No room.')
        : 'No devices are assigned to this room.');
      if (hasSketchRect) notes.push('Its room rectangle will be removed from the sketch. Device pins stay in place.');
      explanation.textContent = notes.join(' ');
      for (const point of points) list.append(text('li', locationFor(point)));
      if (hasSketchRect) list.append(text('li', 'Sketch rectangle on ' + floorLabel + ' will be removed.'));
      confirm.textContent = 'Delete room';
      confirm.disabled = false;
    }
  } else if (pending.type === 'delete-floor') {
    const { floor: targetFloor, onlyFloor, panelRoom, rooms, points, affectedSwitches, hasPlan, hasSketch } =
      previewDeleteFloor(directory, pending.floorId);
    const floorLabel = floorsById.get(targetFloor.id) ?? targetFloor.name;
    element('#operation-title').textContent = 'Delete floor?';
    if (onlyFloor) {
      explanation.textContent = 'Keep at least one floor in the directory.';
      confirm.textContent = 'Delete floor';
      confirm.disabled = true;
    } else if (panelRoom) {
      const panelRoomLabel = roomsById.get(panelRoom.id) ?? panelRoom.name;
      explanation.textContent = 'Cannot delete ' + floorLabel + ' because the main panel is assigned to ' +
        panelRoomLabel + ' on this floor. Use Configure main panel to unassign or move the panel first.';
      const blocker = text('li', 'Main panel room: ' + panelRoomLabel + ' · ' + floorLabel);
      blocker.className = 'conflict';
      list.append(blocker);
      confirm.textContent = 'Delete floor';
      confirm.disabled = true;
    } else {
      const parts: string[] = [];
      if (rooms.length) parts.push(rooms.length + (rooms.length === 1 ? ' room' : ' rooms'));
      if (points.length) parts.push(points.length + (points.length === 1 ? ' device' : ' devices'));
      if (hasPlan) parts.push('its floor-plan image');
      if (hasSketch) parts.push('its room sketch');
      explanation.textContent = 'Delete ' + floorLabel + '? ' + (parts.length
        ? 'This removes ' + parts.join(', ') + '. Breakers and other floors stay in the directory.'
        : 'No rooms, devices, or plans are stored on this floor.');
      for (const r of rooms) list.append(text('li', 'Room removed: ' + (roomsById.get(r.id) ?? r.name)));
      for (const point of points) list.append(text('li', 'Device removed: ' + locationFor(point)));
      for (const sw of affectedSwitches) list.append(text('li', 'Switch link updated: ' + locationFor(sw)));
      if (hasPlan) list.append(text('li', 'Floor-plan image will be removed.'));
      if (hasSketch) list.append(text('li', 'Room sketch will be removed.'));
      confirm.textContent = 'Delete floor';
      confirm.disabled = false;
    }
  } else if (pending.type === 'remove-plan') {
    const { floor: targetFloor, placedPoints, panelPlaced } = previewRemoveFloorPlan(directory, pending.floorId);
    const floorLabel = floorsById.get(targetFloor.id) ?? targetFloor.name;
    element('#operation-title').textContent = 'Remove floor-plan image?';
    explanation.textContent = 'Remove the floor-plan image from ' + floorLabel + '? ' + (placedPoints.length
      ? placedPoints.length + (placedPoints.length === 1
        ? ' device pin on this floor will be cleared. All devices, rooms, breaker links, and switch controls stay in the directory.'
        : ' device pins on this floor will be cleared. All devices, rooms, breaker links, and switch controls stay in the directory.')
      : 'No device pins are placed on this floor. All directory records stay intact.') +
      (panelPlaced ? ' The panel pin will also be cleared; its assigned room stays recorded.' : '');
    if (panelPlaced) list.append(text('li', 'Pin cleared: Main panel'));
    for (const point of placedPoints) list.append(text('li', 'Pin cleared: ' + locationFor(point)));
    confirm.textContent = 'Remove floor-plan image';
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

function reviewDeviceDelete(id: string) {
  operationStale = false;
  pending = { type: 'delete-device', id };
  reviewOperation();
  openOperation();
}

function reviewRoomDelete(roomId: string) {
  operationStale = false;
  pending = { type: 'delete-room', roomId };
  reviewOperation();
  openOperation();
}

function reviewFloorDelete(floorId: string) {
  operationStale = false;
  pending = { type: 'delete-floor', floorId };
  reviewOperation();
  openOperation();
}

function reviewRemovePlan(floorId: string) {
  operationStale = false;
  pending = { type: 'remove-plan', floorId };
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
clearSelection.onclick = () => {
  // The bar works from anywhere in the list, so stay at the first card below it.
  // Clearing makes it stop sticking, so measure first.
  const edge = bulkActions.getBoundingClientRect().bottom;
  selected.clear();
  renderPoints();
  const card = Array.from(element('#points').querySelectorAll<HTMLElement>('article'))
    .find(item => item.getBoundingClientRect().bottom > edge);
  if (card) card.focus({ preventScroll: true });
  else focusFilters();
};
destination.onchange = reviewOperation;
stop.onclick = () => operation.close();
operation.oncancel = event => { if (operating) event.preventDefault(); };
operation.onclose = () => { pending = null; };

operationForm.onsubmit = async event => {
  event.preventDefault();
  if (!pending || confirm.disabled || operating) return;
  const command = pending;
  const hadIncomingSwitchLinks = command.type === 'delete-device'
    && controlLinks(directory, command.id).controlledBy.length > 0;
  const hadRoomDevices = command.type === 'delete-room'
    && directory.points.some(point => point.roomId === command.roomId);
  const removedFloorPoints = command.type === 'delete-floor'
    ? new Set(directory.points.filter(point => point.floorId === command.floorId).map(point => point.id))
    : null;
  const removedFloorRooms = command.type === 'delete-floor'
    ? new Set(directory.rooms.filter(item => item.floorId === command.floorId).map(item => item.id))
    : null;
  const removedPlanPoints = command.type === 'remove-plan'
    ? new Set(directory.points.filter(point => point.floorId === command.floorId && point.placement).map(point => point.id))
    : null;
  const breakerId = destination.value;
  const applyOperation = (current: Directory) => command.type === 'bulk'
      ? bulkAssign(current, command.ids, breakerId)
      : command.type === 'delete-switch'
        ? deleteSwitch(current, command.id)
        : command.type === 'delete-device'
          ? deleteDevice(current, command.id)
          : command.type === 'delete-room'
            ? deleteRoom(current, command.roomId)
            : command.type === 'delete-floor'
              ? deleteFloor(current, command.floorId)
              : command.type === 'remove-plan'
                ? removeFloorPlan(current, command.floorId)
                : deleteBreaker(current, command.breakerId);
  try {
    operating = stop.disabled = confirm.disabled = destination.disabled = true;
    operationError.textContent = '';
    status.textContent = '';
    directory = await saveEdit(directory, applyOperation);
  } catch (reason) {
    operationError.textContent = reason instanceof StaleEdit
      ? 'Not saved. The directory changed in another tab. Cancel and reload before trying again.'
      : reason instanceof InvalidEdit ? 'Not saved. ' + reason.message
      : 'Not saved. No changes were applied. Check browser storage and try again.';
    operationStale = reason instanceof StaleEdit;
    confirm.disabled = operationStale;
    return;
  } finally {
    operating = stop.disabled = false;
    destination.disabled = operationStale || command.type !== 'bulk';
  }
  if (command.type === 'bulk') selected.clear();
  if (command.type === 'delete-switch' || command.type === 'delete-device') {
    selected.delete(command.id);
    if (activeRecord?.id === command.id) activeRecord = null;
    if (spotlightPin === command.id) spotlightPin = null;
  }
  if (command.type === 'delete-room' && filterRoom.value === command.roomId) filterRoom.value = '';
  if (command.type === 'delete-floor') {
    if (removedFloorPoints) {
      for (const id of removedFloorPoints) selected.delete(id);
      if (activeRecord?.kind === 'device' && removedFloorPoints.has(activeRecord.id)) activeRecord = null;
      if (spotlightPin && removedFloorPoints.has(spotlightPin)) spotlightPin = null;
    }
    if (filterFloor.value === command.floorId) filterFloor.value = '';
    if (removedFloorRooms?.has(filterRoom.value)) filterRoom.value = '';
  }
  if (command.type === 'remove-plan' && spotlightPin && removedPlanPoints?.has(spotlightPin)) spotlightPin = null;
  operation.close();
  render();
  const message = command.type === 'bulk' ? command.ids.length + ' devices assigned as inferred.'
    : command.type === 'delete-switch' ? 'Switch deleted. Controlled devices kept their own assignments.'
      : command.type === 'delete-device'
        ? (hadIncomingSwitchLinks ? 'Device deleted. Incoming switch links were updated.' : 'Device deleted.')
        : command.type === 'delete-room'
          ? (hadRoomDevices ? 'Room deleted. Its devices remain in the directory with no room.' : 'Room deleted.')
          : command.type === 'delete-floor' ? 'Floor deleted. Breakers and remaining floors were kept.'
            : command.type === 'remove-plan' ? 'Floor-plan image removed. Directory records were kept.'
              : 'Breaker deleted. Its former devices are still in the directory.';
  status.textContent = message;
  if (command.type === 'remove-plan') element('#plan-status').textContent = message;
  if (command.type === 'bulk') {
    focusFilters();
    return;
  }
  const focusTarget = command.type === 'delete-switch' || command.type === 'delete-device' ? '#add-point'
    : command.type === 'delete-room' ? '#add-room'
      : command.type === 'delete-floor' ? '#add-floor'
        : command.type === 'remove-plan' ? '#choose-plan'
          : '#add-breaker';
  element(focusTarget).focus();
};

function populateFilterRooms() {
  options(filterRoom, [
    ['', 'Any room'],
    ['none', unassignedRoomLabel],
    ...roomChoices(directory, {
      floorId: filterFloor.value || undefined,
      reserved: ['Any room', unassignedRoomLabel],
    }).map(choice => [choice.id, choice.label] as const),
  ]);
}
function render() {
  options(filterFloor, [['', 'Any floor'], ...floorOptionPairs(['Any floor'])]);
  populateFilterRooms();
  options(filterCircuit, [['', 'Any circuit'], ['none', 'Unassigned'], ...breakerOptions()]);
  renderBreakers();
  renderPoints();
  renderDetails();
  revisions.hold(directory.revision);
  syncStaleBanner();
  syncBackup();
  planControls.sync();
}

function syncStaleBanner() {
  const banner = element('#stale-banner');
  const stale = revisions.isStale();
  if (banner.hidden === !stale) return;
  banner.hidden = !stale;
  // Filled after the live region is shown so screen readers announce it.
  element('#stale-message').textContent = stale
    ? 'Workspace updated in another tab. Reload before editing; unsaved entries here will be lost.'
    : '';
}
// Both bars change height as they wrap or show the banner.
const stickyObserver = new ResizeObserver(syncStickyHeights);
stickyObserver.observe(stickyTop);
stickyObserver.observe(bulkActions);
element('#reload-latest').onclick = () => location.reload();
function noticeRevision(revision: string | null) {
  revisions.notice(revision);
  if (!directory) return;
  syncStaleBanner();
}
onRevision(revision => {
  noticeRevision(revision);
  if (directory) syncBackup();
});

function busy(value: boolean) {
  fields.disabled = cancel.disabled = submit.disabled = submitAnother.disabled = value;
  submit.textContent = value ? 'Saving…' : 'Save';
}

const editTypes = ['floor', 'room', 'breaker', 'point'] as const;
editTypes.forEach((type, index) => { editButtons[index]!.onclick = () => edit(type); });
cancel.onclick = () => editor.close();
editor.oncancel = event => { if (submit.disabled) event.preventDefault(); };
search.oninput = renderFilteredViews;
for (const target of [filterFloor, filterRoom, filterKind, filterCircuit, filterConfidence]) {
  target.onchange = () => {
    if (target === filterFloor) {
      populateFilterRooms();
      // Choosing a different floor to view is a newer cue than where the last device went.
      if (filterFloor.value && filterFloor.value !== lastLocation?.floorId) lastLocation = null;
    }
    renderFilteredViews();
  };
}
// The map orders its own list and only needs to know which devices match, so
// reordering the directory leaves it alone unless a Show on map pin must go.
sort.onchange = () => {
  if (spotlightPin) renderFilteredViews();
  else renderPoints();
};
// The button hides once nothing is filtered, so focus moves to the search field.
clearFilters.onclick = () => { resetFilters(); renderFilteredViews(); search.focus(); };

const recordLists = { floor: 'floors', room: 'rooms', breaker: 'breakers', point: 'points' } as const;

function focusSavedRecord({ type, id, fromMap }: typeof editing) {
  if (addingAtSlot !== null && focusPanelSlot(layoutView, addingAtSlot)) return;
  // applyEdit appends new records. Use their IDs, independent of display order or duplicate names.
  const savedId = id ?? directory[recordLists[type]].at(-1)?.id;
  if (fromMap) {
    const action = Array.from(document.querySelectorAll<HTMLButtonElement>('#map-directory [data-edit-record]'))
      .find(button => button.dataset.editRecord === savedId);
    // A floor move or active filter can remove the row. Stay in the same map.
    (action ?? element('#map-add-device')).focus();
    return;
  }
  if (!savedId || !focusRecord(savedId)) element('#add-' + type).focus();
}

form.onsubmit = async event => {
  event.preventDefault();
  if (submit.disabled) return;
  const { type, id } = editing;
  const addAnother = event.submitter === submitAnother;
  const name = nameInput.value;
  let command: Edit;
  switch (type) {
    case 'floor': command = { type, id, name, level: levelInput.valueAsNumber }; break;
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
  const roomName = type === 'point' && room.value === newRoomChoice ? newRoomName.value : null;
  busy(true);
  error.textContent = editorStatus.textContent = '';
  status.textContent = '';
  try {
    directory = await saveEdit(directory, current => command.type === 'point' && roomName !== null
      ? applyPointInNewRoom(current, command, roomName) : applyEdit(current, command));
  } catch (reason) {
    error.textContent = reason instanceof StaleEdit
      ? 'Not saved. The directory changed in another tab. Reload before editing again.'
      : reason instanceof InvalidEdit ? reason.message
      : 'Not saved. Check browser storage and available space, then try again.';
    return;
  } finally {
    busy(false);
  }
  const savedFloorId = floor.value;
  // applyEdit appends new records, so a room added with this device is the last one.
  const savedRoomId = roomName !== null ? directory.rooms.at(-1)!.id : room.value || null;
  if (type === 'point' && !id) lastLocation = { floorId: savedFloorId, roomId: savedRoomId ?? '' };
  // Replace old openers while the dialog is still modal.
  render();
  if (addAnother) {
    edit('point', undefined, editing.fromMap ? savedFloorId : undefined);
    editorStatus.textContent = 'Saved ' + name.trim() + ' · ' + locationLabel(directory, savedFloorId, savedRoomId) + '. Add the next device.';
    nameInput.focus();
    return;
  }
  editor.close();
  focusSavedRecord(editing);
  status.textContent = 'Saved in this browser.';
};

const enablePanelPrint = setupPanelPrint(() => directory);
const enablePanelSettings = setupPanelSettings(() => directory, next => {
  directory = next;
  render();
  status.textContent = 'Main panel settings saved in this browser.';
});
const panelPositions = setupPanelEditor(
  () => directory,
  () => resolveSelection(directory, activeRecord).breaker?.id,
  next => {
    directory = next;
    render();
    status.textContent = 'Panel positions saved in this browser.';
  },
  slot => focusPanelSlot(layoutView, slot),
  slot => {
    edit('breaker');
    positions.value = String(slot);
    addingAtSlot = slot;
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

const openVerify = setupVerify(() => directory, (next, id) => {
  directory = next;
  render();
  status.textContent = 'Device marked verified. Saved in this browser.';
  if (verifiedFocus === 'detail') element('#device-detail').focus();
  // A confidence filter can hide the device as soon as it is verified.
  else if (!focusRecord(id)) focusFilters();
});

const syncBackup = setupBackup(() => directory, next => {
  pinControls.resetWorkspace();
  directory = next;
  selected.clear();
  activeRecord = null;
  spotlightPin = null;
  // Only a successful restore or erase reaches here; cancels keep the room walk.
  lastLocation = null;
  resetFilters();
  status.textContent = '';
  render();
}, () => !editor.open && !operation.open && !switchDialog.open && !verifyDialog.open && !printDialog.open && !panelEditor.open && !panelSettings.open && !sketchEditor.open && !scaleEditor.open && !element<HTMLDialogElement>('#plan-preview').open, revisions.isStale, noticeRevision);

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
  id => planControls.showFloor(id),
  () => selectRecord(null),
);

const syncPins = pinControls.sync;
panelOnMap.onclick = () => pinControls.openPanel();

const openSketchEditor = setupSketchEditor(() => directory, next => {
  directory = next;
  render();
  element('#plan-status').textContent = 'Room sketch saved in this browser.';
});

setupSketchScale(() => directory, next => {
  directory = next;
  render();
  element('#plan-status').textContent = 'Floor scale saved in this browser.';
});

const planControls = setupFloorPlans(() => directory, next => {
  directory = next;
  render();
}, () => !editor.open && !operation.open && !switchDialog.open && !verifyDialog.open && !printDialog.open && !panelEditor.open && !panelSettings.open && !sketchEditor.open && !scaleEditor.open && !eraseDialog.open && !element<HTMLDialogElement>('#restore-preview').open, () => { renderLocations(); syncPins(); }, openSketchEditor, reviewRemovePlan);

try {
  directory = await load();
  options(filterKind, [['', 'Any type'], ...deviceKinds.map(k => [k, k] as const)]);
  options(filterConfidence, [['', 'Any confidence'], ...confidenceOptions, ['unassigned', 'Unassigned']]);
  render();
  status.textContent = '';
  for (const control of [...editButtons, filters, layoutToggle]) control.disabled = false;
  enablePanelPrint();
  panelPositions.enable();
  enablePanelSettings();
} catch {
  status.className = 'failure';
  status.textContent = 'Cannot open local data. Close any other directory tabs, check browser storage and reload. Editing is disabled.';
}
