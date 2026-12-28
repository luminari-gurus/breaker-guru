import { updateLiveText } from './live-text.js';
import { deviceLabels, floorLabels, localRoomLabels, unassignedRoomLabel } from './labels.js';
import { clearPlacement, floorSurface, setPlacement, type DeviceKind, type Directory, type Point } from './model.js';
import { setPanelPlacement } from './panel-config.js';
import { panelRoom } from './panel-positions.js';
import {
  percentPosition, placementPercentFields, pointOnImage, resolvePointerPinTarget, type Placement,
} from './placement.js';
import { type circuitView } from './circuits.js';
import { breakerName, byName, confidenceOf, textOrder } from './query.js';
import { artboardHeight, artboardWidth } from './room-sketch.js';
import { save, StaleEdit } from './storage.js';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const levels = [1, 1.5, 2, 3];
const symbols: Record<DeviceKind, string> = { Outlet: 'O', Light: 'L', Switch: 'S', 'Hardwired equipment': 'H', Other: '?' };
const stateText = { inferred: 'Inferred', verified: 'Verified', unassigned: 'Unassigned' };
const stateMark = { inferred: '~', verified: '✓', unassigned: '–' };

function position(element: HTMLElement, point: Placement) {
  element.style.left = point.x * 100 + '%';
  element.style.top = point.y * 100 + '%';
}

export function setupPins(
  current: () => Directory,
  committed: (next: Directory) => void,
  openRecord: (id: string | undefined, floorId: string) => void,
  view: (floorId: string) => ReturnType<typeof circuitView>,
  selectPoint: (id: string, focusDetail: boolean) => void,
  highlightedPoint: () => string | null,
  showFloor: (id: string) => void,
  clearActive: () => void,
) {
  const floor = get<HTMLSelectElement>('plan-floor');
  const viewport = get('map-viewport');
  const stage = get('map-stage');
  const image = get<HTMLImageElement>('saved-plan');
  const sketch = get('saved-sketch');
  const activeSurface = () => !sketch.hidden ? sketch : !image.hidden ? image : null;
  const pins = get('map-pins');
  const draftPin = get('map-draft-pin');
  const panelRow = get('map-panel');
  const panelAction = get<HTMLButtonElement>('place-panel');
  const list = get('map-device-lists');
  const selection = get('map-selection');
  const zoomIn = get<HTMLButtonElement>('zoom-in');
  const zoomOut = get<HTMLButtonElement>('zoom-out');
  const reset = get<HTMLButtonElement>('zoom-reset');
  const names = get<HTMLInputElement>('show-pin-names');
  const add = get<HTMLButtonElement>('map-add-device');
  const form = get<HTMLFormElement>('placement-editor');
  const placementTitle = get('placement-title');
  const editorFields = get<HTMLFieldSetElement>('placement-editor-fields');
  const x = get<HTMLInputElement>('pin-x');
  const y = get<HTMLInputElement>('pin-y');
  const removeNote = get('placement-remove-note');
  const clearButton = get<HTMLButtonElement>('clear-location');
  const cancel = get<HTMLButtonElement>('cancel-location');
  const submit = get<HTMLButtonElement>('save-location');
  const error = get('placement-error');
  const status = get('map-status');
  let lastFloor = '';
  let lastImage: Blob | null = null;
  let hadSketch = false;
  let level = 0;
  // A null ID is the main panel, which is not a device.
  let editing: { before: Directory; id: string | null; placed: boolean } | null = null;
  let placementInvoker: 'summary' | 'list' | null = null;
  let removing = false;
  let committing = false;
  let down: { id: number; x: number; y: number } | null = null;
  let dragged = false;
  let wheel = 0;

  /** Zooms around a point in the viewport, or back to the top left when there is none. */
  function updateZoom(next: number, anchor: { x: number; y: number } | null) {
    const old = levels[level]!;
    const scale = levels[Math.max(0, Math.min(levels.length - 1, next))]!;
    const origin = anchor && { x: viewport.scrollLeft + anchor.x, y: viewport.scrollTop + anchor.y };
    level = levels.indexOf(scale);
    stage.style.width = scale * 100 + '%';
    if (anchor && origin) {
      // Only the stage scales; the viewport's padding does not.
      const padding = { x: stage.offsetLeft, y: stage.offsetTop };
      viewport.scrollTo((origin.x - padding.x) * scale / old + padding.x - anchor.x,
        (origin.y - padding.y) * scale / old + padding.y - anchor.y);
    }
    else viewport.scrollTo(0, 0);
    updateLiveText(get('zoom-level'), Math.round(scale * 100) + '%');
    zoomIn.disabled = level === levels.length - 1;
    zoomOut.disabled = level === 0;
    setHoveredPin(null);
  }

  const center = () => ({ x: viewport.clientWidth / 2, y: viewport.clientHeight / 2 });

  const pointField = () => percentPosition(x.valueAsNumber, y.valueAsNumber);
  function updateDraft() {
    const point = editing && !removing ? pointField() : null;
    draftPin.hidden = !point;
    if (point) position(draftPin, point);
  }

  function syncPlacementMode() {
    editorFields.disabled = committing || removing;
    stage.classList.toggle('placing', Boolean(editing) && !removing);
    removeNote.hidden = !removing;
    clearButton.hidden = !editing?.placed;
    clearButton.textContent = removing ? 'Keep editing' : 'Clear pin…';
    submit.textContent = removing ? 'Clear pin' : 'Save pin location';
    submit.classList.toggle('danger', removing);
    updateDraft();
  }

  function begin(target: { id: string | null; name: string; floorId: string; placement?: Placement }, suggested?: Placement,
    invoker: 'summary' | 'list' = 'list') {
    const before = current();
    if (committing || target.floorId !== floor.value ||
        !before.floors.some(record => record.id === target.floorId && floorSurface(record))) return;
    editing = { before, id: target.id, placed: Boolean(target.placement) };
    placementInvoker = target.id === null ? null : invoker;
    removing = false;
    setHoveredPin(null);
    placementTitle.textContent = 'Edit pin location: ' + (target.id === null
      ? target.name
      : deviceLabels(before).get(target.id)?.label ?? target.name);
    removeNote.textContent = target.id === null
      ? 'Clearing this pin removes only the panel’s location on the map. Its assigned room, slots, and breakers stay in place.'
      : 'Clearing this pin removes only its location on the map. The device record, breaker assignment, and switch links stay in place.';
    // Drops floating-point noise only, so saving an untouched field keeps its stored location.
    const start = placementPercentFields(target.placement ?? suggested, 10);
    x.value = start.x;
    y.value = start.y;
    error.textContent = '';
    status.textContent = '';
    form.hidden = false;
    submit.disabled = false;
    clearButton.disabled = false;
    if (target.id === null) renderLocations();
    else selectPoint(target.id, false);
    syncPlacementMode();
    // Focus the non-editable title rather than a numeric input so touch devices
    // do not open a numeric keyboard over the map on entry.
    placementTitle.focus({ preventScroll: true });
    form.scrollIntoView({ block: 'start' });
  }

  function beginPanel() {
    const directory = current();
    const room = panelRoom(directory);
    if (!room || editing) return;
    // A drawn room gives a useful first guess. Nothing is stored until it is saved.
    const drawn = directory.floors.find(item => item.id === room.floorId)?.sketch?.rooms.find(rect => rect.roomId === room.id);
    begin({ id: null, name: 'Main panel', floorId: room.floorId, placement: directory.panelSettings?.placement }, drawn && {
      x: (drawn.x + drawn.width / 2) / artboardWidth, y: (drawn.y + drawn.height / 2) / artboardHeight,
    });
  }

  const panelPin = () => pins.querySelector<HTMLButtonElement>('.panel-pin');
  const pinActions = new WeakMap<HTMLButtonElement, () => void>();
  let hoveredPin: HTMLButtonElement | null = null;

  function setHoveredPin(next: HTMLButtonElement | null) {
    if (hoveredPin === next) return;
    hoveredPin?.classList.remove('pin-hovered');
    hoveredPin = next;
    hoveredPin?.classList.add('pin-hovered');
  }

  function resolvePointerPin(clientX: number, clientY: number): HTMLButtonElement | null {
    const candidates = Array.from(pins.querySelectorAll<HTMLButtonElement>('button.map-pin:not(:disabled)')).map(pin => {
      const markerEl = pin.querySelector<HTMLElement>('.pin-marker');
      return {
        target: pin,
        marker: (markerEl ?? pin).getBoundingClientRect(),
        hit: pin.getBoundingClientRect(),
        circular: pin.classList.contains('pin-verified') || pin.classList.contains('pin-unassigned'),
        pressed: pin.getAttribute('aria-pressed') === 'true',
      };
    });
    return resolvePointerPinTarget(candidates, clientX, clientY);
  }

  function bindPinAction(pin: HTMLButtonElement, activate: () => void) {
    pinActions.set(pin, activate);
    pin.onclick = event => {
      // Keep keyboard and programmatic activations on the focused button; resolve
      // pointer/touch taps to the visible or nearest pin so transparent 44px hit
      // targets never steal taps from an adjacent pin's visible marker.
      const pointerType = 'pointerType' in event ? (event as PointerEvent).pointerType : '';
      const target = event.detail > 0 || Boolean(pointerType)
        ? (resolvePointerPin(event.clientX, event.clientY) ?? pin) : pin;
      pinActions.get(target)?.();
    };
  }

  /** Shows the panel pin, or starts placing it when there is none. */
  function openPanel() {
    const directory = current();
    const room = panelRoom(directory);
    if (!room || committing) return;
    if (editing) {
      status.textContent = 'Finish or cancel the pin edit before opening the panel on the map.';
      form.scrollIntoView({ block: 'start' });
      cancel.focus({ preventScroll: true });
      return;
    }
    showFloor(room.floorId);
    status.textContent = '';
    const target = directory.floors.find(item => item.id === room.floorId);
    if (!floorSurface(target)) {
      const floorName = target ? (floorLabels(directory).get(target.id) ?? target.name) : '';
      status.textContent = 'Choose a floor-plan image or start a blank room sketch for ' + floorName + ' before placing the panel.';
      get('choose-plan').focus();
    } else if (directory.panelSettings?.placement) {
      viewport.focus();
      panelPin()?.focus();
    } else beginPanel();
  }

  function stopEditing() {
    editing = null;
    placementInvoker = null;
    removing = false;
    form.hidden = true;
    editorFields.disabled = false;
    removeNote.hidden = true;
    clearButton.hidden = true;
    clearButton.disabled = false;
    clearButton.textContent = 'Clear pin…';
    submit.textContent = 'Save pin location';
    submit.classList.remove('danger');
    stage.classList.remove('placing');
    draftPin.hidden = true;
    down = null;
    dragged = false;
    setHoveredPin(null);
  }

  function showSelection(point: Point, buttonKind: 'marker' | 'inspect') {
    selectPoint(point.id, false);
    const activated = (buttonKind === 'marker' ? pins : list).querySelectorAll<HTMLButtonElement>('button');
    Array.from(activated).find(button =>
      button.dataset.point === point.id && button.dataset.kind === buttonKind)?.focus();
  }

  /** A name suffix identifies the record for assistive tech while the visible label stays short. */
  function action(label: string, handler: () => void, nameSuffix?: string) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = label;
    if (nameSuffix) button.setAttribute('aria-label', label + nameSuffix);
    button.onclick = handler;
    return button;
  }

  function renderPanel(directory: Directory) {
    const room = panelRoom(directory);
    panelRow.hidden = room?.floorId !== floor.value;
    if (!room || panelRow.hidden) return;
    const roomLabel = localRoomLabels(directory).get(room.id) ?? room.name;
    const placement = directory.panelSettings?.placement;
    get('map-panel-summary').textContent = 'Main panel · ' + roomLabel + (placement ? ' · Placed' : ' · Not on plan');
    panelAction.textContent = placement ? 'Move panel pin' : 'Place panel pin';
    panelAction.disabled = committing || Boolean(editing);
    if (!placement) return;
    const pin = action('', () => {});
    bindPinAction(pin, () => {
      status.textContent = 'Main panel · ' + roomLabel + '.';
      pin.focus();
    });
    pin.className = 'map-pin panel-pin';
    pin.disabled = Boolean(editing);
    pin.setAttribute('aria-label', 'Main panel pin · ' + roomLabel);
    const marker = document.createElement('span');
    marker.className = 'pin-marker';
    marker.textContent = 'Panel';
    pin.append(marker);
    position(pin, placement);
    pins.append(pin);
  }

  function renderLocations() {
    const directory = current();
    const coverage = view(floor.value);
    const { point: selectedPoint, breaker, visible, floor: counts } = coverage;
    const labels = deviceLabels(directory);
    const floorsById = floorLabels(directory);
    const explicit = highlightedPoint();
    const extra = coverage.currentPoints.find(point => point.id === explicit &&
      point.placement && !visible.has(point.id));
    const points = coverage.currentPoints.filter(point =>
      visible.has(point.id) || point.id === extra?.id || point.id === editing?.id)
      .sort((a, b) => textOrder.compare(labels.get(a.id)?.label ?? a.name, labels.get(b.id)?.label ?? b.name) || byName(a, b));
    const onCurrentFloor = selectedPoint?.floorId === floor.value;
    const selectedInfo = selectedPoint ? labels.get(selectedPoint.id) : undefined;
    const otherFloor = selectedPoint ? floorsById.get(selectedPoint.floorId) : undefined;
    const floorHasPlan = directory.floors.some(record => record.id === floor.value && floorSurface(record));
    updateLiveText(selection, selectedPoint
      ? 'Selected: ' + (selectedInfo?.shortName ?? selectedPoint.name) + ' · ' +
        (selectedInfo?.room ?? unassignedRoomLabel) + ' · ' + selectedPoint.kind + ' · ' +
        stateText[confidenceOf(selectedPoint)] +
        (onCurrentFloor ? (selectedPoint.placement ? ' · Placed' : ' · Not on plan') :
          ' · On ' + (otherFloor ?? 'another floor'))
      : 'No device selected.');
    updateLiveText(get('map-circuit'), breaker
      ? 'Selected circuit: ' + breakerName(breaker) + ' · ' + coverage.linked.length +
        (coverage.linked.length === 1 ? ' linked device' : ' linked devices')
      : selectedPoint ? 'This device is unassigned. No circuit selected.' : 'No circuit selected.');
    get('clear-active-record').hidden = !selectedPoint && !breaker;
    const pinPanel = get('map-pin-actions');
    const pinSummary = get('map-pin-summary');
    const pinQuick = get('map-pin-quick-actions');
    pinQuick.replaceChildren();
    if (!selectedPoint) {
      pinPanel.hidden = true;
      updateLiveText(pinSummary, '');
    } else {
      pinPanel.hidden = false;
      const shortName = selectedInfo?.shortName ?? selectedPoint.name;
      const roomName = selectedInfo?.room ?? unassignedRoomLabel;
      const deviceLabel = selectedInfo?.label ?? selectedPoint.name;
      const association = breaker ? breakerName(breaker) : 'Unassigned';
      updateLiveText(pinSummary, 'Selected pin: ' + shortName + ' · ' + roomName + ' · ' + selectedPoint.kind +
        ' · Recorded association: ' + association + ' · ' + stateText[confidenceOf(selectedPoint)] +
        (onCurrentFloor ? (selectedPoint.placement ? ' · Placed' : ' · Not on plan') :
          ' · On ' + (otherFloor ?? 'another floor')));
      const details = action('Device details', () => {
        selectPoint(selectedPoint.id, true);
      }, ' for selected pin: ' + deviceLabel);
      details.dataset.point = selectedPoint.id;
      details.disabled = Boolean(editing);
      pinQuick.append(details);
      if (onCurrentFloor && floorHasPlan) {
        const place = action(selectedPoint.placement ? 'Move pin' : 'Place pin',
          () => begin(selectedPoint, undefined, 'summary'),
          ' for selected pin: ' + deviceLabel);
        place.dataset.point = selectedPoint.id;
        place.dataset.editPin = selectedPoint.id;
        place.disabled = committing || Boolean(editing);
        pinQuick.append(place);
      }
    }
    const floors = get('circuit-floors');
    floors.hidden = !breaker;
    floors.replaceChildren();
    if (breaker) for (const entry of coverage.floors) {
      const row = document.createElement('li');
      const onFloor = entry.id === floor.value;
      const floorName = floorsById.get(entry.id) ?? entry.name;
      const name = onFloor ? floorName + ' (current floor)' : floorName;
      row.textContent = name + ' · ' + entry.placed + ' placed · ' + entry.unplaced + ' unplaced';
      if (entry.shown !== entry.placed) row.append(' · ' + entry.shown + ' placed match current filters');
      if (!onFloor) row.append(action('View floor: ' + floorName, () => { showFloor(entry.id); floor.focus(); }));
      floors.append(row);
    }
    const note = get('map-filter-note');
    const hasVisiblePins = coverage.currentPoints.some(point => point.placement && visible.has(point.id));
    const hasAnyPins = coverage.currentPoints.some(point => point.placement);
    let explanation = '';
    if (breaker && counts?.placed && !counts.shown) {
      explanation = 'No placed devices on the selected circuit match the current filters on this floor.';
    } else if (breaker && !counts?.placed) {
      explanation = 'No placed devices on the selected circuit on this floor. See unplaced devices and other floors.';
    } else if (hasAnyPins && !hasVisiblePins) {
      explanation = 'No placed devices match the current filters on this floor.';
    }
    if (extra) explanation += (explanation ? ' ' : '') +
      'The device requested with Show on map is visible for context even though it does not match the filters.';
    updateLiveText(note, explanation);
    setHoveredPin(null);
    pins.replaceChildren();
    list.replaceChildren();
    renderPanel(directory);
    for (const type of ['placed', 'unplaced'] as const) {
      const heading = document.createElement('h4');
      heading.textContent = type === 'placed' ? 'Placed on plan' : 'Not on plan';
      const group = document.createElement('ul');
      list.append(heading);
      if (type === 'unplaced' && breaker && counts) {
        const summary = document.createElement('p');
        summary.textContent = 'Selected circuit: ' + counts.unplaced + ' unplaced on this floor.';
        list.append(summary);
      }
      const visible = points.filter(point => Boolean(point.placement) === (type === 'placed'));
      if (!visible.length) {
        const none = document.createElement('li');
        const hasUnderlying = coverage.currentPoints.some(point => Boolean(point.placement) === (type === 'placed'));
        none.textContent = hasUnderlying ? 'None match the current filters.' : 'None';
        group.append(none);
      }
      for (const point of visible) {
        const state = stateText[confidenceOf(point)];
        const onCircuit = Boolean(breaker && point.assignment?.breakerId === breaker.id);
        const info = labels.get(point.id);
        const deviceLabel = info?.label ?? point.name;
        const shortName = info?.shortName ?? point.name;
        const roomName = info?.room ?? unassignedRoomLabel;
        const row = document.createElement('li');
        const summary = document.createElement('p');
        summary.textContent = shortName + ' · ' + roomName + ' · ' + point.kind + ' · ' + state + (onCircuit ? ' · On selected circuit' : '');
        const actions = document.createElement('div');
        actions.className = 'inline';
        const inspect = action('Inspect', () => showSelection(point, 'inspect'), ' ' + deviceLabel);
        inspect.dataset.point = point.id;
        inspect.dataset.kind = 'inspect';
        inspect.setAttribute('aria-pressed', String(selectedPoint?.id === point.id));
        inspect.disabled = Boolean(editing);
        const details = action('Edit record', () => openRecord(point.id, point.floorId), ': ' + deviceLabel);
        details.dataset.editRecord = point.id;
        actions.append(inspect, action('Device details', () => selectPoint(point.id, true), ': ' + deviceLabel), details);
        if (floorHasPlan) {
          const place = action(point.placement ? 'Move pin' : 'Place pin', () => begin(point), ': ' + deviceLabel);
          place.disabled = committing || Boolean(editing);
          place.dataset.editPin = point.id;
          actions.append(place);
        }
        row.append(summary, actions);
        group.append(row);
        if (!point.placement) continue;
        const confidence = confidenceOf(point);
        const pin = action('', () => {});
        bindPinAction(pin, () => showSelection(point, 'marker'));
        pin.className = 'map-pin pin-' + confidence;
        pin.dataset.confidence = confidence;
        if (onCircuit) {
          pin.classList.add('circuit-pin');
          pin.setAttribute('aria-description', 'On selected circuit');
        }
        pin.dataset.point = point.id;
        pin.dataset.kind = 'marker';
        pin.disabled = Boolean(editing);
        pin.setAttribute('aria-label', deviceLabel + ' pin · ' + point.kind + ' · ' + state);
        pin.setAttribute('aria-pressed', String(selectedPoint?.id === point.id));
        const marker = document.createElement('span');
        marker.className = 'pin-marker';
        marker.setAttribute('aria-hidden', 'true');
        marker.textContent = symbols[point.kind] + stateMark[confidence];
        pin.append(marker);
        position(pin, point.placement);
        // The accessible name already covers this. Names near an edge open inwards.
        const name = document.createElement('span');
        name.className = 'pin-name';
        name.setAttribute('aria-hidden', 'true');
        name.textContent = shortName;
        if (point.placement.x < .25) name.classList.add('from-left');
        else if (point.placement.x > .75) name.classList.add('from-right');
        if (point.placement.y > .8) name.classList.add('above');
        pin.append(name);
        pins.append(pin);
      }
      list.append(group);
    }
  }

  function focusPlacement(id: string | null, invoker: 'summary' | 'list' | null = 'list') {
    if (id === null) { panelAction.focus(); return; }
    const root = invoker === 'summary' ? get('map-pin-quick-actions') : list;
    // Filters changed during the edit can hide the device from the list.
    (Array.from(root.querySelectorAll<HTMLButtonElement>('button'))
      .find(button => button.dataset.editPin === id) ?? viewport).focus();
  }

  function sync() {
    const directory = current();
    const selected = directory.floors.find(record => record.id === floor.value);
    const surface = floorSurface(selected);
    const blob = selected?.plan?.blob ?? null;
    const usesSketch = Boolean(selected?.sketch);
    if (lastFloor !== floor.value) {
      if (editing) status.textContent = 'Pin edit canceled when the floor changed.';
      stopEditing();
    }
    if (lastFloor !== floor.value || lastImage !== blob || hadSketch !== usesSketch) updateZoom(0, null);
    lastFloor = floor.value;
    lastImage = blob;
    hadSketch = usesSketch;
    viewport.classList.toggle('map-viewport-sketch', usesSketch);
    viewport.setAttribute('aria-label', usesSketch ? 'Room sketch map' : 'Scrollable floor-plan map');
    if (usesSketch) viewport.removeAttribute('aria-keyshortcuts');
    else viewport.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown ArrowLeft ArrowRight');
    get('map-zoom-controls').hidden = usesSketch;
    get('image-map-help').hidden = usesSketch;
    get('sketch-map-help').hidden = !usesSketch;
    // Use the validated stored dimensions, not asynchronously decoded intrinsic
    // dimensions, to reserve the viewport geometry before exposing the pins.
    stage.style.aspectRatio = surface ? surface.width + ' / ' + surface.height : '';
    get('map-explore').hidden = !surface;
    add.disabled = !floor.value;
    if (editing && directory.revision !== editing.before.revision) {
      error.textContent = 'The directory changed. Cancel this pin edit and try again; nothing was moved.';
      submit.disabled = true;
      clearButton.disabled = true;
    }
    renderLocations();
  }

  viewport.onkeydown = event => {
    // Native overflow-arrow behavior differs in touch-enabled browsers.
    // Own this shortcut only on the viewport itself, not its pins or other controls.
    if (hadSketch || event.target !== viewport || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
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
    down = event.target === activeSurface() && event.button === 0
      ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
    dragged = false;
  };
  stage.onpointermove = event => {
    if (down?.id !== event.pointerId) return;
    // The button can be released outside the window, before the drag was captured.
    if (event.buttons === 0) { down = null; return; }
    const moved = { x: event.clientX - down.x, y: event.clientY - down.y };
    if (!dragged && Math.hypot(moved.x, moved.y) <= 7) return;
    // Touch already pans natively. Capturing only once a drag starts leaves plain clicks on the image.
    if (event.pointerType === 'mouse' && !hadSketch) {
      if (!dragged) stage.setPointerCapture(event.pointerId);
      // Pan by each step, so zooming or scrolling mid-drag does not make the map jump.
      viewport.scrollBy(-moved.x, -moved.y);
      down.x = event.clientX;
      down.y = event.clientY;
    }
    dragged = true;
  };
  stage.onpointerup = () => { down = null; };
  stage.onpointercancel = () => { dragged = true; down = null; setHoveredPin(null); };
  // Align mouse/pen hover preview with resolvePointerPin while leaving touch untouched.
  viewport.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch' || editing || event.buttons !== 0) {
      setHoveredPin(null);
      return;
    }
    setHoveredPin(resolvePointerPin(event.clientX, event.clientY));
  });
  viewport.addEventListener('pointerleave', () => setHoveredPin(null));
  viewport.addEventListener('pointercancel', () => setHoveredPin(null));
  viewport.addEventListener('pointerdown', event => {
    if (event.pointerType === 'touch') setHoveredPin(null);
  });
  viewport.addEventListener('scroll', () => setHoveredPin(null));
  pins.addEventListener('focusin', event => {
    if (event.target !== hoveredPin) setHoveredPin(null);
  });
  // Trackpad pinches also arrive as wheel events with Ctrl held.
  viewport.addEventListener('wheel', event => {
    if (hadSketch || !event.ctrlKey) return;
    event.preventDefault();
    // Some browsers report mouse wheels in lines rather than pixels.
    const delta = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? event.deltaY : event.deltaY * 20;
    wheel = Math.sign(delta) === Math.sign(wheel) ? wheel + delta : delta;
    if (Math.abs(wheel) < 40) return;
    const view = viewport.getBoundingClientRect();
    updateZoom(level + (wheel < 0 ? 1 : -1), {
      x: event.clientX - view.left - viewport.clientLeft, y: event.clientY - view.top - viewport.clientTop,
    });
    wheel = 0;
  }, { passive: false });
  const syncNames = () => { pins.classList.toggle('show-names', names.checked); };
  names.onchange = syncNames;
  // Some browsers restore a checkbox on reload without a change event.
  syncNames();
  stage.onclick = event => {
    const surface = activeSurface();
    if (!editing || removing || committing || submit.disabled || !surface || event.target !== surface || dragged ||
        (surface === image && (!image.complete || image.naturalWidth === 0))) return;
    const point = pointOnImage(event.clientX, event.clientY, surface.getBoundingClientRect());
    if (!point) return;
    if (document.activeElement === x || document.activeElement === y) {
      (document.activeElement as HTMLElement).blur();
    }
    // A hundredth of a percent is readable and well under a pixel on screen.
    const fields = placementPercentFields(point, 2);
    x.value = fields.x;
    y.value = fields.y;
    updateDraft();
    status.textContent = 'Location previewed. Use Save pin location to apply it.';
  };
  x.oninput = y.oninput = updateDraft;
  panelAction.onclick = beginPanel;
  add.onclick = () => openRecord(undefined, floor.value);
  get('clear-active-record').onclick = () => { clearActive(); floor.focus(); };
  zoomIn.onclick = () => { if (!hadSketch) updateZoom(level + 1, center()); };
  zoomOut.onclick = () => { if (!hadSketch) updateZoom(level - 1, center()); };
  reset.onclick = () => { if (!hadSketch) updateZoom(0, null); };
  clearButton.onclick = () => {
    if (!editing?.placed || committing) return;
    removing = !removing;
    error.textContent = '';
    status.textContent = '';
    syncPlacementMode();
  };
  cancel.onclick = () => {
    if (!editing || committing) return;
    const id = editing.id;
    const invoker = placementInvoker;
    stopEditing();
    renderLocations();
    focusPlacement(id, invoker);
    status.textContent = 'Pin edit canceled.';
  };

  form.onsubmit = async event => {
    event.preventDefault();
    if (!editing || committing || submit.disabled) return;
    const { before, id } = editing;
    const clearing = removing;
    if (current().revision !== before.revision) {
      error.textContent = 'The directory changed. Cancel this pin edit and try again; nothing was moved.';
      submit.disabled = true;
      clearButton.disabled = true;
      return;
    }
    let proposed: Directory;
    try {
      if (clearing) {
        proposed = id === null ? setPanelPlacement(before, null) : clearPlacement(before, id);
      } else {
        const placement = pointField();
        if (!placement) {
          error.textContent = 'Enter two percentages between 0 and 100.';
          return;
        }
        proposed = id === null ? setPanelPlacement(before, placement) : setPlacement(before, id, placement);
      }
    } catch (reason) {
      error.textContent = reason instanceof Error ? reason.message : 'The previous pin location is unchanged.';
      return;
    }
    committing = cancel.disabled = submit.disabled = clearButton.disabled = editorFields.disabled = true;
    floor.disabled = true;
    error.textContent = '';
    let next: Directory;
    try {
      next = await save(before, proposed);
    } catch (reason) {
      const stale = reason instanceof StaleEdit;
      error.textContent = stale
        ? 'Not saved. The directory changed in another tab. Reload before trying again.'
        : 'Not saved. The previous location is unchanged. Try again.';
      submit.disabled = stale;
      clearButton.disabled = stale;
      return;
    } finally {
      committing = cancel.disabled = floor.disabled = false;
      editorFields.disabled = removing;
      if (!submit.disabled) clearButton.disabled = false;
    }
    stopEditing();
    committed(next);
    submit.disabled = false;
    // Stay at the map to show the result; filters can hide the pin, and clearing removes it.
    const pin = id === null ? panelPin()
      : Array.from(pins.querySelectorAll<HTMLButtonElement>('button')).find(button => button.dataset.point === id);
    if (pin) pin.focus();
    else focusPlacement(id);
    status.textContent = clearing
      ? id === null ? 'Panel pin cleared. Its assigned room stays recorded.'
        : 'Pin location cleared. The device record stays in the directory.'
      : 'Pin location saved in this browser.';
  };
  return {
    sync,
    openPanel,
    resetWorkspace() {
      stopEditing();
      x.value = '';
      y.value = '';
      error.textContent = '';
      status.textContent = '';
      placementTitle.textContent = 'Edit pin location';
    },
  };
}
