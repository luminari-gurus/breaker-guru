import { setPlacement, type DeviceKind, type Directory, type Point } from './model.js';
import { percentPosition, pointOnImage, type Placement } from './placement.js';
import { byName, confidenceOf } from './query.js';
import { save, StaleEdit } from './storage.js';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const levels = [1, 1.5, 2, 3];
const symbols: Record<DeviceKind, string> = { Outlet: 'O', Light: 'L', Switch: 'S', 'Hardwired equipment': 'H', Other: '?' };
const stateText = { inferred: 'Inferred', verified: 'Verified', unassigned: 'Unassigned' };
const stateMark = { inferred: 'I', verified: 'V', unassigned: 'U' };

function position(element: HTMLElement, point: Placement) {
  element.style.left = point.x * 100 + '%';
  element.style.top = point.y * 100 + '%';
}

export function setupPins(
  current: () => Directory,
  committed: (next: Directory) => void,
  openRecord: (id: string | undefined, floorId: string) => void,
) {
  const floor = get<HTMLSelectElement>('plan-floor');
  const viewport = get('map-viewport');
  const stage = get('map-stage');
  const image = get<HTMLImageElement>('saved-plan');
  const pins = get('map-pins');
  const draftPin = get('map-draft-pin');
  const list = get('map-device-lists');
  const selection = get('map-selection');
  const zoomIn = get<HTMLButtonElement>('zoom-in');
  const zoomOut = get<HTMLButtonElement>('zoom-out');
  const reset = get<HTMLButtonElement>('zoom-reset');
  const add = get<HTMLButtonElement>('map-add-device');
  const form = get<HTMLFormElement>('placement-editor');
  const x = get<HTMLInputElement>('pin-x');
  const y = get<HTMLInputElement>('pin-y');
  const cancel = get<HTMLButtonElement>('cancel-location');
  const submit = get<HTMLButtonElement>('save-location');
  const error = get('placement-error');
  const status = get('map-status');
  let lastFloor = '';
  let lastImage: Blob | null = null;
  let selected: string | null = null;
  let level = 0;
  let editing: { before: Directory; id: string } | null = null;
  let committing = false;
  let down: { id: number; x: number; y: number } | null = null;
  let dragged = false;

  function updateZoom(next: number, center = true) {
    const old = levels[level]!;
    const scale = levels[Math.max(0, Math.min(levels.length - 1, next))]!;
    const origin = { x: viewport.scrollLeft + viewport.clientWidth / 2, y: viewport.scrollTop + viewport.clientHeight / 2 };
    level = levels.indexOf(scale);
    stage.style.width = scale * 100 + '%';
    if (center) viewport.scrollTo(origin.x * scale / old - viewport.clientWidth / 2,
      origin.y * scale / old - viewport.clientHeight / 2);
    else viewport.scrollTo(0, 0);
    get('zoom-level').textContent = Math.round(scale * 100) + '%';
    zoomIn.disabled = level === levels.length - 1;
    zoomOut.disabled = level === 0;
  }

  const pointField = () => percentPosition(x.valueAsNumber, y.valueAsNumber);
  function updateDraft() {
    const point = editing ? pointField() : null;
    draftPin.hidden = !point;
    if (point) position(draftPin, point);
  }

  function begin(point: Point) {
    const before = current();
    if (committing || point.floorId !== floor.value ||
        !before.floors.some(record => record.id === point.floorId && record.plan)) return;
    editing = { before, id: point.id };
    selected = point.id;
    get('placement-title').textContent = 'Edit pin location: ' + point.name;
    x.value = point.placement ? String(point.placement.x * 100) : '';
    y.value = point.placement ? String(point.placement.y * 100) : '';
    error.textContent = '';
    status.textContent = '';
    form.hidden = false;
    stage.classList.add('placing');
    submit.disabled = false;
    renderLocations();
    updateDraft();
    x.focus();
  }

  function stopEditing() {
    editing = null;
    form.hidden = true;
    stage.classList.remove('placing');
    draftPin.hidden = true;
    down = null;
    dragged = false;
  }

  function showSelection(point: Point, buttonKind: 'marker' | 'inspect') {
    selected = point.id;
    renderLocations();
    const activated = (buttonKind === 'marker' ? pins : list).querySelectorAll<HTMLButtonElement>('button');
    Array.from(activated).find(button =>
      button.dataset.point === point.id && button.dataset.kind === buttonKind)?.focus();
  }

  function action(label: string, handler: () => void) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = label;
    button.onclick = handler;
    return button;
  }

  function renderLocations() {
    const directory = current();
    const points = directory.points.filter(point => point.floorId === floor.value).sort(byName);
    const selectedPoint = points.find(point => point.id === selected);
    if (!selectedPoint) selected = null;
    selection.textContent = selectedPoint
      ? 'Selected: ' + selectedPoint.name + ' · ' + selectedPoint.kind + ' · ' +
        stateText[confidenceOf(selectedPoint)] + (selectedPoint.placement ? ' · Placed' : ' · Not on plan')
      : 'No device selected.';
    pins.replaceChildren();
    list.replaceChildren();
    const floorHasPlan = directory.floors.some(record => record.id === floor.value && record.plan);
    for (const type of ['placed', 'unplaced'] as const) {
      const heading = document.createElement('h4');
      heading.textContent = type === 'placed' ? 'Placed on plan' : 'Not on plan';
      const group = document.createElement('ul');
      const visible = points.filter(point => Boolean(point.placement) === (type === 'placed'));
      if (!visible.length) {
        const none = document.createElement('li');
        none.textContent = 'None';
        group.append(none);
      }
      for (const point of visible) {
        const state = stateText[confidenceOf(point)];
        const row = document.createElement('li');
        const summary = document.createElement('p');
        summary.textContent = point.name + ' · ' + point.kind + ' · ' + state;
        const actions = document.createElement('div');
        actions.className = 'inline';
        const inspect = action('Inspect ' + point.name, () => showSelection(point, 'inspect'));
        inspect.dataset.point = point.id;
        inspect.dataset.kind = 'inspect';
        inspect.setAttribute('aria-pressed', String(selected === point.id));
        inspect.disabled = Boolean(editing);
        const details = action('Edit record: ' + point.name, () => openRecord(point.id, point.floorId));
        actions.append(inspect, details);
        if (floorHasPlan) {
          const place = action((point.placement ? 'Move pin: ' : 'Place pin: ') + point.name, () => begin(point));
          place.disabled = committing || Boolean(editing);
          place.dataset.editPin = point.id;
          actions.append(place);
        }
        row.append(summary, actions);
        group.append(row);
        if (!point.placement) continue;
        const pin = action(symbols[point.kind] + stateMark[confidenceOf(point)], () => showSelection(point, 'marker'));
        pin.className = 'map-pin';
        pin.dataset.point = point.id;
        pin.dataset.kind = 'marker';
        pin.disabled = Boolean(editing);
        pin.setAttribute('aria-label', point.name + ' pin · ' + point.kind + ' · ' + state);
        pin.setAttribute('aria-pressed', String(selected === point.id));
        position(pin, point.placement);
        pins.append(pin);
      }
      list.append(heading, group);
    }
  }

  function focusPlacement(id: string) {
    Array.from(list.querySelectorAll<HTMLButtonElement>('button'))
      .find(button => button.dataset.editPin === id)?.focus();
  }

  function sync() {
    const directory = current();
    const plan = directory.floors.find(record => record.id === floor.value)?.plan;
    const blob = plan?.blob ?? null;
    if (lastFloor !== floor.value) {
      if (editing) status.textContent = 'Pin edit canceled when the floor changed.';
      selected = null;
      stopEditing();
    }
    if (lastFloor !== floor.value || lastImage !== blob) updateZoom(0, false);
    lastFloor = floor.value;
    lastImage = blob;
    // Use the validated stored dimensions, not asynchronously decoded intrinsic
    // dimensions, to reserve the viewport geometry before exposing the pins.
    stage.style.aspectRatio = plan ? plan.width + ' / ' + plan.height : '';
    get('map-explore').hidden = !plan;
    add.disabled = !floor.value;
    if (editing && directory.revision !== editing.before.revision) {
      error.textContent = 'The directory changed. Cancel this pin edit and try again; nothing was moved.';
      submit.disabled = true;
    }
    renderLocations();
  }

  viewport.onkeydown = event => {
    // Native overflow-arrow behavior differs in touch-enabled browsers.
    // Own this shortcut only on the viewport itself, not its pins or other controls.
    if (event.target !== viewport || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const distance = 48;
    switch (event.key) {
      case 'ArrowLeft': viewport.scrollLeft -= distance; break;
      case 'ArrowRight': viewport.scrollLeft += distance; break;
      case 'ArrowUp': viewport.scrollTop -= distance; break;
      case 'ArrowDown': viewport.scrollTop += distance; break;
      default: return;
    }
    event.preventDefault();
  };

  stage.onpointerdown = event => {
    down = event.target === image ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
    dragged = false;
  };
  stage.onpointermove = event => {
    if (down?.id === event.pointerId && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 7) dragged = true;
  };
  stage.onpointercancel = () => { dragged = true; down = null; };
  stage.onclick = event => {
    if (!editing || committing || submit.disabled || event.target !== image || dragged ||
        !image.complete || image.naturalWidth === 0) return;
    const point = pointOnImage(event.clientX, event.clientY, image.getBoundingClientRect());
    if (!point) return;
    x.value = String(point.x * 100);
    y.value = String(point.y * 100);
    updateDraft();
    status.textContent = 'Location previewed. Use Save pin location to apply it.';
  };
  x.oninput = y.oninput = updateDraft;
  add.onclick = () => openRecord(undefined, floor.value);
  zoomIn.onclick = () => updateZoom(level + 1);
  zoomOut.onclick = () => updateZoom(level - 1);
  reset.onclick = () => updateZoom(0, false);
  cancel.onclick = () => {
    if (!editing || committing) return;
    const id = editing.id;
    stopEditing();
    renderLocations();
    focusPlacement(id);
    status.textContent = 'Pin edit canceled.';
  };

  form.onsubmit = async event => {
    event.preventDefault();
    if (!editing || committing || submit.disabled) return;
    const { before, id } = editing;
    if (current().revision !== before.revision) {
      error.textContent = 'The directory changed. Cancel this pin edit and try again; nothing was moved.';
      submit.disabled = true;
      return;
    }
    const placement = pointField();
    if (!placement) {
      error.textContent = 'Enter two percentages between 0 and 100.';
      return;
    }
    committing = cancel.disabled = submit.disabled = get<HTMLFieldSetElement>('placement-editor-fields').disabled = true;
    floor.disabled = true;
    error.textContent = '';
    let next: Directory;
    try {
      next = await save(before, setPlacement(before, id, placement));
    } catch (reason) {
      const stale = reason instanceof StaleEdit;
      error.textContent = stale
        ? 'Not saved. The directory changed in another tab. Reload before trying again.'
        : 'Not saved. The previous location is unchanged. Try again.';
      submit.disabled = stale;
      return;
    } finally {
      committing = cancel.disabled = get<HTMLFieldSetElement>('placement-editor-fields').disabled = floor.disabled = false;
    }
    stopEditing();
    committed(next);
    submit.disabled = false;
    focusPlacement(id);
    status.textContent = 'Pin location saved in this browser.';
  };
  return sync;
}
