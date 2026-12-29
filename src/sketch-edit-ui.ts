import { floorLabels } from './labels.js';
import type { Directory } from './model.js';
import { panelRoom } from './panel-positions.js';
import { pointOnImage } from './placement.js';
import {
  formatLength, fromUnits, parseLength, roundLength, scaleDepth, scaleSnapLabel, toUnits, widthToFit, type RoomSize,
} from './room-scale.js';
import {
  artboardHeight, artboardWidth, describeRoomSize, minRoomSize, minScaledRoomSize, moveRoom, moveScaledRoom,
  newSketchRoomLabel, rectangleStyle, resizeRoomCorner, resizeScaledRoom, roomCorners,
  sketchRoomChoices, validRoomRect, type RoomBounds, type RoomCorner,
} from './room-sketch.js';
import { type SketchRoomEdit } from './sketch-edit.js';
import { zoomSketch } from './sketch-scale.js';
import { saveSketchRoom, StaleEdit } from './storage.js';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const idValue = (id: string) => 'room:' + id;
const startingBounds: RoomBounds = { x: 100, y: 100, width: 300, height: 225 };

export function setupSketchEditor(current: () => Directory, committed: (next: Directory) => void) {
  const trigger = get<HTMLButtonElement>('edit-room-sketch');
  const dialog = get<HTMLDialogElement>('room-sketch-editor');
  const form = dialog.querySelector('form')!;
  const fields = get<HTMLFieldSetElement>('sketch-room-fields');
  const geometry = get<HTMLFieldSetElement>('sketch-room-geometry');
  const selector = get<HTMLSelectElement>('sketch-room-choice');
  const name = get<HTMLInputElement>('sketch-room-name');
  const x = get<HTMLInputElement>('sketch-room-x');
  const y = get<HTMLInputElement>('sketch-room-y');
  const width = get<HTMLInputElement>('sketch-room-width');
  const height = get<HTMLInputElement>('sketch-room-height');
  // On a floor drawn to scale these replace the drawing-unit fields, which
  // then only hold the rectangle that the entered lengths work out to.
  const real = {
    x: get<HTMLInputElement>('sketch-real-x'), y: get<HTMLInputElement>('sketch-real-y'),
    width: get<HTMLInputElement>('sketch-real-width'), height: get<HTMLInputElement>('sketch-real-height'),
  };
  const zoom = get<HTMLButtonElement>('sketch-room-zoom');
  const canvas = get('room-sketch-preview');
  const draftShape = get('room-sketch-draft');
  const handles = get('room-sketch-handles');
  const corners = roomCorners.map(corner => ({
    corner, handle: handles.querySelector<HTMLElement>('[data-room-corner="' + corner + '"]')!,
  }));
  const snap = get<HTMLInputElement>('sketch-room-snap');
  const grip = handles.querySelector<HTMLElement>('[data-room-move]')!;
  const note = get('sketch-room-preview-note');
  const problem = get('sketch-room-error');
  const cancel = get<HTMLButtonElement>('sketch-room-cancel');
  const confirm = get<HTMLButtonElement>('sketch-room-save');
  const remove = get<HTMLButtonElement>('sketch-room-remove');
  let before: Directory | null = null;
  // The saved workspace, or the same one redrawn smaller while this draft makes space.
  let base: Directory | null = null;
  let size: RoomSize | null = null;
  let zoomTo: number | undefined;
  let zoomOffer: number | null = null;
  let floorId = '';
  let removing = false;
  let saving = false;
  let stale = false;
  let drag: {
    // Moving the room involves no corner.
    pointer: number; handle: HTMLElement; corner: RoomCorner | null; bounds: RoomBounds; size: RoomSize | null; moved: boolean;
    clientX: number; clientY: number; scaleX: number; scaleY: number;
  } | null = null;
  let suppressDragClick = false;

  const readBounds = (): RoomBounds => ({
    x: x.valueAsNumber, y: y.valueAsNumber, width: width.valueAsNumber, height: height.valueAsNumber,
  });
  function writeBounds(bounds: RoomBounds) {
    x.value = String(bounds.x);
    y.value = String(bounds.y);
    width.value = String(bounds.width);
    height.value = String(bounds.height);
    const scale = drawnScale();
    if (!scale) return;
    const estimate = (units: number) => formatLength(roundLength(fromUnits(units, scale), scale.unit), scale.unit);
    real.x.value = estimate(bounds.x);
    real.y.value = estimate(bounds.y);
    real.width.value = size?.width != null ? formatLength(size.width, scale.unit) : estimate(bounds.width);
    real.height.value = size?.length != null ? formatLength(size.length, scale.unit) : estimate(bounds.height);
  }

  function readReal(side: keyof typeof real) {
    const scale = drawnScale();
    if (!scale) return;
    const length = parseLength(real[side].value, scale.unit);
    ({ x, y, width, height })[side].value = length === null ? '' : String(toUnits(length, scale));
    // Rounding both a position and a size up can push a room that fits one unit past the border.
    if (x.valueAsNumber + width.valueAsNumber === artboardWidth + 1) x.value = String(x.valueAsNumber - 1);
    if (y.valueAsNumber + height.valueAsNumber === artboardHeight + 1) y.value = String(y.valueAsNumber - 1);
    if (side === 'x' || side === 'y') return;
    size = { width: size?.width ?? null, length: size?.length ?? null, [side === 'width' ? 'width' : 'length']: length };
    if (size.width === null && size.length === null) size = null;
  }

  const roomId = () => selector.value === 'new' ? undefined : selector.value.slice('room:'.length);
  const drawing = () => base?.floors.find(floor => floor.id === floorId)?.sketch;
  const drawnScale = () => drawing()?.scale;
  const rectangle = () => drawing()?.rooms
    .find(shape => shape.roomId === roomId());

  /** Explains why entered lengths cannot be drawn, and offers to make space if that would help. */
  function scaledProblem(bounds: RoomBounds): string {
    const scale = drawnScale()!;
    if (Object.values(bounds).some(Number.isNaN)) return 'Enter lengths such as 12 ft 6 in, 12.5 or 3.8 m.';
    if (bounds.width < minScaledRoomSize || bounds.height < minScaledRoomSize) {
      return 'Rooms on this floor must be at least ' + formatLength(fromUnits(minScaledRoomSize, scale), scale.unit) + ' on each side.';
    }
    zoomOffer = widthToFit(fromUnits(bounds.x, scale) + (size?.width ?? fromUnits(bounds.width, scale)),
      fromUnits(bounds.y, scale) + (size?.length ?? fromUnits(bounds.height, scale)), scale.unit);
    if (zoomOffer !== null) {
      try { zoomSketch(base!, floorId, zoomOffer); }
      catch (reason) {
        zoomOffer = null;
        return 'This room does not fit here. ' + (reason instanceof Error ? reason.message : '');
      }
    }
    return 'This room does not fit here. Move it' +
      (zoomOffer === null ? ' or enter smaller dimensions.' : ', or zoom the whole floor out to make space.');
  }

  function update() {
    const exists = rectangle();
    const bounds = readBounds();
    const scale = drawnScale();
    // A small room from a floor that was once to scale can keep its size.
    const minimum = scale ? minScaledRoomSize : Math.min(minRoomSize, exists?.width ?? minRoomSize, exists?.height ?? minRoomSize);
    const validBounds = validRoomRect({ roomId: 'draft', ...bounds }) && bounds.width >= minimum && bounds.height >= minimum;
    zoomOffer = null;
    zoom.hidden = true;
    const cleanName = name.value.trim();
    remove.hidden = !exists;
    remove.textContent = removing ? 'Keep editing' : 'Remove rectangle…';
    geometry.disabled = removing;
    confirm.textContent = removing ? 'Remove rectangle' : 'Save rectangle';
    draftShape.hidden = removing || !validBounds;
    if (!draftShape.hidden) {
      Object.assign(draftShape.style, rectangleStyle(bounds));
      draftShape.textContent = cleanName || 'Room preview';
      for (const { corner, handle } of corners) {
        const horizontal = bounds.x + (corner.endsWith('right') ? bounds.width : 0);
        const vertical = bounds.y + (corner.startsWith('bottom') ? bounds.height : 0);
        handle.style.left = horizontal / artboardWidth * 100 + '%';
        handle.style.top = vertical / artboardHeight * 100 + '%';
      }
      grip.style.left = (bounds.x + bounds.width / 2) / artboardWidth * 100 + '%';
      grip.style.top = (bounds.y + bounds.height / 2) / artboardHeight * 100 + '%';
    }
    confirm.disabled = true;
    problem.textContent = '';
    if (!before || current().revision !== before.revision || get<HTMLSelectElement>('plan-floor').value !== floorId) {
      stale = true;
    }
    handles.hidden = draftShape.hidden || saving || stale;
    if (stale) {
      note.textContent = '';
      problem.textContent = 'Not saved. The workspace or selected floor changed. Cancel and reopen the editor.';
      return null;
    }
    if (removing) {
      note.textContent = 'This removes the rectangle only. The named room, device assignments, and pins stay in place.';
      const id = roomId();
      if (!id || !exists) return null;
      confirm.disabled = saving || Boolean(drag);
      return { kind: 'remove', roomId: id } as const;
    }
    if (!validBounds && scale) {
      note.textContent = scaledProblem(bounds);
      zoom.hidden = zoomOffer === null;
      if (zoomOffer !== null) zoom.textContent = 'Zoom out to ' + formatLength(zoomOffer, scale.unit) + ' wide';
      return null;
    }
    if (!validBounds) {
      note.textContent = 'Keep the rectangle inside the 1000 × 750 drawing area. Width and height must each be at least ' + minRoomSize + ' units.';
      return null;
    }
    note.textContent = cleanName
      ? scale ? 'Preview: ' + describeRoomSize({ ...bounds, size }, scale) + '.' + (zoomTo === undefined ? ''
        : ' Saving also redraws this floor\u2019s rooms and pins smaller, with the same real sizes and layout.')
      : 'Preview: left ' + bounds.x + ', top ' + bounds.y + ', width ' + bounds.width + ', height ' + bounds.height + '.'
      : 'Enter a name to save this room.';
    if (!cleanName || cleanName.length > 80) return null;
    confirm.disabled = saving || Boolean(drag);
    return { kind: 'draw', bounds, name: cleanName, size, zoomTo } as const;
  }

  function loadChoice() {
    finishDrag(false, false);
    removing = false;
    const selected = roomId();
    base = before;
    zoomTo = undefined;
    const saved = rectangle();
    size = saved?.size ?? null;
    name.value = before?.rooms.find(room => room.id === selected)?.name ?? '';
    writeBounds(saved ?? startingBounds);
    paintSurroundings();
    update();
  }

  function paintSurroundings() {
    const selected = roomId();
    canvas.querySelectorAll('.sketch-preview-existing, .sketch-preview-pin').forEach(shape => shape.remove());
    const shapes = drawing()?.rooms ?? [];
    const named = new Map(before?.rooms.filter(room => room.floorId === floorId).map(room => [room.id, room.name]));
    for (const rect of shapes) {
      if (rect.roomId === selected) continue;
      const shape = document.createElement('div');
      shape.className = 'sketch-room sketch-preview-existing';
      Object.assign(shape.style, rectangleStyle(rect));
      shape.textContent = named.get(rect.roomId) ?? '';
      canvas.insertBefore(shape, draftShape);
    }
    // Pins are for reference only; they stay put while rooms change.
    const placements = (base?.points ?? []).filter(point => point.floorId === floorId).map(point => point.placement);
    if (base && panelRoom(base)?.floorId === floorId) placements.push(base.panelSettings?.placement);
    for (const placement of placements) {
      if (!placement) continue;
      const pin = document.createElement('span');
      pin.className = 'sketch-preview-pin';
      pin.style.left = placement.x * 100 + '%';
      pin.style.top = placement.y * 100 + '%';
      canvas.insertBefore(pin, handles);
    }
    const scale = drawnScale();
    get('room-sketch-scale-note').textContent = scale
      ? 'This floor is drawn to scale: the drawing area covers ' + formatLength(scale.width, scale.unit) + ' × ' +
        formatLength(scaleDepth(scale), scale.unit) + '.'
      : 'The artboard is 1000 × 750 drawing units. Set a floor scale to use real measurements.';
    get('sketch-unit-fields').hidden = Boolean(scale);
    get('sketch-real-fields').hidden = !scale;
    get('sketch-room-snap-label').textContent = scale
      ? 'Snap to ' + scaleSnapLabel(scale.unit) + ' steps while dragging' : 'Snap to the grid while dragging';
  }

  zoom.onclick = () => {
    const scale = drawnScale();
    if (!base || !scale || zoomOffer === null || saving) return;
    const drawn = readBounds();
    const [next, factor] = [{ ...scale, width: zoomOffer }, scale.width / zoomOffer];
    base = zoomSketch(base, floorId, zoomOffer);
    zoomTo = zoomOffer;
    const across = size?.width != null ? toUnits(size.width, next) : Math.round(drawn.width * factor);
    const down = size?.length != null ? toUnits(size.length, next) : Math.round(drawn.height * factor);
    writeBounds({
      x: Math.min(Math.round(drawn.x * factor), artboardWidth - across),
      y: Math.min(Math.round(drawn.y * factor), artboardHeight - down), width: across, height: down,
    });
    paintSurroundings();
    update();
    // The button hides itself, so keep keyboard users beside the result.
    (confirm.disabled ? name : confirm).focus();
  };

  function open(id?: string) {
    if (dialog.open || saving) return;
    if (!get('placement-editor').hidden) {
      get('plan-status').textContent = 'Finish or cancel the pin edit before editing the room sketch.';
      return;
    }
    base = before = current();
    const floor = before.floors.find(item => item.id === get<HTMLSelectElement>('plan-floor').value);
    if (!floor?.sketch) return;
    floorId = floor.id;
    stale = false;
    const floorName = floorLabels(before).get(floor.id) ?? floor.name;
    get('room-sketch-editor-title').textContent = 'Edit room sketch: ' + floorName;
    const rooms = sketchRoomChoices(before.rooms.filter(room => room.floorId === floor.id), floor.sketch);
    selector.replaceChildren(new Option(newSketchRoomLabel, 'new'), ...rooms.map(room =>
      new Option(room.label, idValue(room.id))));
    selector.value = id && rooms.some(room => room.id === id) ? idValue(id) : 'new';
    loadChoice();
    dialog.showModal();
    dialog.scrollTop = 0;
  }

  function finishDrag(restore: boolean, repaint = true) {
    if (!drag) return;
    const active = drag;
    drag = null;
    if (active.handle.hasPointerCapture(active.pointer)) active.handle.releasePointerCapture(active.pointer);
    if (restore) { size = active.size; writeBounds(active.bounds); }
    if (repaint) update();
  }

  function dragTo(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointer) return;
    const x = event.clientX - drag.clientX;
    const y = event.clientY - drag.clientY;
    // An unsteady tap is not a drag, and must not snap the room somewhere else.
    if (!drag.moved && Math.hypot(x, y) <= 3) return;
    drag.moved = true;
    const scale = drawnScale();
    if (scale) {
      const next = drag.corner
        ? resizeScaledRoom(drag.bounds, drag.size, drag.corner, x * drag.scaleX, y * drag.scaleY, snap.checked, scale)
        : { bounds: moveScaledRoom(drag.bounds, x * drag.scaleX, y * drag.scaleY, snap.checked, scale), size: drag.size };
      size = next.size;
      writeBounds(next.bounds);
    } else writeBounds(drag.corner
      ? resizeRoomCorner(drag.bounds, drag.corner, x * drag.scaleX, y * drag.scaleY, snap.checked)
      : moveRoom(drag.bounds, x * drag.scaleX, y * drag.scaleY, snap.checked));
    update();
  }

  // A captured pointer can synthesize a click as it is released. Keep it
  // out of both placement and dialog buttons, but allow the next real tap.
  dialog.addEventListener('pointerdown', event => {
    if (event.isPrimary && !drag) suppressDragClick = false;
  }, true);
  dialog.addEventListener('click', event => {
    if (!suppressDragClick || event.detail === 0) return;
    suppressDragClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  // iOS can start native scrolling despite touch-action: none on a corner or grip.
  // Cancel the native touch gesture on its original handle; pointer capture
  // still drives the drag, and a touch that starts anywhere else can scroll.
  const consumeCornerTouch = (event: TouchEvent) => {
    if (event.cancelable) event.preventDefault();
  };
  for (const handle of [...corners.map(({ handle }) => handle), grip]) {
    handle.addEventListener('touchstart', consumeCornerTouch, { passive: false });
    handle.addEventListener('touchmove', consumeCornerTouch, { passive: false });
  }

  canvas.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0 || drag || removing || stale || saving || handles.hidden) return;
    // A finger or stylus on the room scrolls the dialog; the grip moves the room instead.
    const moves = event.target === grip || (event.target === draftShape && event.pointerType === 'mouse');
    const target = moves ? { corner: null, handle: event.target as HTMLElement }
      : corners.find(({ handle }) => handle === event.target);
    if (!target) return;
    const bounds = readBounds();
    const view = canvas.getBoundingClientRect();
    if (!validRoomRect({ roomId: 'draft', ...bounds }) || view.width <= 0 || view.height <= 0) return;
    // Keep the same handle DOM node through updates and use deltas so grabbing
    // its enlarged touch target never jumps the rectangle to the pointer.
    target.handle.setPointerCapture(event.pointerId);
    drag = {
      ...target, pointer: event.pointerId, bounds, size, moved: false, clientX: event.clientX, clientY: event.clientY,
      scaleX: artboardWidth / view.width, scaleY: artboardHeight / view.height,
    };
    suppressDragClick = true;
    event.preventDefault();
    update();
  };
  canvas.onpointermove = dragTo;
  canvas.onpointerup = event => {
    if (event.pointerId !== drag?.pointer) return;
    dragTo(event);
    finishDrag(false);
  };
  canvas.onpointercancel = canvas.onlostpointercapture = event => {
    if (event.pointerId === drag?.pointer) finishDrag(true);
  };

  trigger.onclick = () => open();
  selector.onchange = loadChoice;
  for (const field of [name, x, y, width, height]) field.oninput = () => { finishDrag(false, false); update(); };
  for (const side of ['x', 'y', 'width', 'height'] as const) {
    real[side].oninput = () => { finishDrag(false, false); readReal(side); update(); };
  }
  remove.onclick = () => { finishDrag(true, false); removing = !removing; update(); };
  canvas.onclick = event => {
    if (event.target !== canvas || drag || removing || stale || saving) return;
    const point = pointOnImage(event.clientX, event.clientY, canvas.getBoundingClientRect());
    if (!point) return;
    const w = width.valueAsNumber;
    const h = height.valueAsNumber;
    if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) ||
        w < minScaledRoomSize || h < minScaledRoomSize || w > artboardWidth || h > artboardHeight) return;
    writeBounds(moveRoom({ x: 0, y: 0, width: w, height: h },
      point.x * artboardWidth, point.y * artboardHeight));
    update();
  };
  cancel.onclick = () => dialog.close();
  dialog.onkeydown = event => {
    if (event.key === 'Escape' && drag) {
      event.preventDefault();
      finishDrag(true);
    }
  };
  dialog.oncancel = event => {
    if (saving || drag) event.preventDefault();
    if (drag) finishDrag(true);
  };
  dialog.onclose = () => {
    if (dialog.open) return;
    finishDrag(false, false);
    base = before = null;
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving || drag || confirm.disabled || !before) return;
    const preview = update();
    if (!preview) return;
    const selected = roomId();
    const edit: SketchRoomEdit = preview.kind === 'remove' ? preview
      : { ...preview, roomId: selected ?? crypto.randomUUID(), create: selected === undefined };
    saving = fields.disabled = cancel.disabled = confirm.disabled = true;
    let next: Directory;
    try {
      next = await saveSketchRoom(before, floorId, edit);
    } catch (reason) {
      stale = reason instanceof StaleEdit;
      problem.textContent = stale
        ? 'Not saved. The workspace changed in another tab. Cancel, reload and try again.'
        : 'Not saved. ' + (reason instanceof Error && !(reason instanceof DOMException)
          ? reason.message : 'The sketch is unchanged. Check browser storage and try again.');
      confirm.disabled = stale;
      return;
    } finally {
      saving = fields.disabled = cancel.disabled = false;
    }
    committed(next);
    dialog.close();
    const source = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-sketch-room]'))
      .find(button => button.dataset.sketchRoom === edit.roomId);
    (source ?? trigger).focus();
  };
  return open;
}
