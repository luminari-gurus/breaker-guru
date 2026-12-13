import type { Directory } from './model.js';
import { pointOnImage } from './placement.js';
import { byName } from './query.js';
import { artboardHeight, artboardWidth, minRoomSize, rectangleStyle, validRoomRect, type RoomBounds } from './room-sketch.js';
import { type SketchRoomEdit } from './sketch-edit.js';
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
  const canvas = get('room-sketch-preview');
  const draftShape = get('room-sketch-draft');
  const note = get('sketch-room-preview-note');
  const problem = get('sketch-room-error');
  const cancel = get<HTMLButtonElement>('sketch-room-cancel');
  const confirm = get<HTMLButtonElement>('sketch-room-save');
  const remove = get<HTMLButtonElement>('sketch-room-remove');
  let before: Directory | null = null;
  let floorId = '';
  let removing = false;
  let saving = false;
  let stale = false;
  let openedFromRoom: string | undefined;

  const roomId = () => selector.value === 'new' ? undefined : selector.value.slice('room:'.length);
  const rectangle = () => before?.floors.find(floor => floor.id === floorId)?.sketch?.rooms
    .find(shape => shape.roomId === roomId());

  function update() {
    const exists = rectangle();
    const bounds = { x: x.valueAsNumber, y: y.valueAsNumber, width: width.valueAsNumber, height: height.valueAsNumber };
    const validBounds = validRoomRect({ roomId: 'draft', ...bounds });
    const cleanName = name.value.trim();
    remove.hidden = !exists;
    remove.textContent = removing ? 'Keep editing' : 'Remove rectangle…';
    geometry.disabled = removing;
    confirm.textContent = removing ? 'Remove rectangle' : 'Save rectangle';
    draftShape.hidden = removing || !validBounds;
    if (!draftShape.hidden) {
      Object.assign(draftShape.style, rectangleStyle(bounds));
      draftShape.textContent = cleanName || 'Room preview';
    }
    confirm.disabled = true;
    problem.textContent = '';
    if (!before || current().revision !== before.revision || get<HTMLSelectElement>('plan-floor').value !== floorId) {
      stale = true;
    }
    if (stale) {
      note.textContent = '';
      problem.textContent = 'Not saved. The workspace or selected floor changed. Cancel and reopen the editor.';
      return null;
    }
    if (removing) {
      note.textContent = 'This removes the rectangle only. The named room, device assignments, and pins stay in place.';
      const id = roomId();
      if (!id || !exists) return null;
      confirm.disabled = saving;
      return { kind: 'remove', roomId: id } as const;
    }
    if (!validBounds) {
      note.textContent = 'Keep the rectangle inside the 1000 × 750 drawing area. Width and height must each be at least ' + minRoomSize + ' units.';
      return null;
    }
    note.textContent = cleanName
      ? 'Preview: left ' + bounds.x + ', top ' + bounds.y + ', width ' + bounds.width + ', height ' + bounds.height + '.'
      : 'Enter a name to save this room.';
    if (!cleanName || cleanName.length > 80) return null;
    confirm.disabled = saving;
    return { kind: 'draw', bounds, name: cleanName } as const;
  }

  function loadChoice() {
    removing = false;
    const selected = roomId();
    const bounds = rectangle() ?? startingBounds;
    name.value = before?.rooms.find(room => room.id === selected)?.name ?? '';
    x.value = String(bounds.x);
    y.value = String(bounds.y);
    width.value = String(bounds.width);
    height.value = String(bounds.height);
    canvas.querySelectorAll('.sketch-preview-existing').forEach(shape => shape.remove());
    const shapes = before?.floors.find(floor => floor.id === floorId)?.sketch?.rooms ?? [];
    const named = new Map(before?.rooms.filter(room => room.floorId === floorId).map(room => [room.id, room.name]));
    for (const rect of shapes) {
      if (rect.roomId === selected) continue;
      const shape = document.createElement('div');
      shape.className = 'sketch-room sketch-preview-existing';
      Object.assign(shape.style, rectangleStyle(rect));
      shape.textContent = named.get(rect.roomId) ?? '';
      canvas.insertBefore(shape, draftShape);
    }
    update();
  }

  function open(id?: string) {
    if (dialog.open || saving) return;
    if (!get('placement-editor').hidden) {
      get('plan-status').textContent = 'Finish or cancel the pin edit before editing the room sketch.';
      return;
    }
    before = current();
    const floor = before.floors.find(item => item.id === get<HTMLSelectElement>('plan-floor').value);
    if (!floor?.sketch) return;
    floorId = floor.id;
    openedFromRoom = id;
    stale = false;
    get('room-sketch-editor-title').textContent = 'Edit room sketch: ' + floor.name;
    const rooms = before.rooms.filter(room => room.floorId === floor.id).sort(byName);
    const drawn = new Set(floor.sketch.rooms.map(rect => rect.roomId));
    selector.replaceChildren(new Option('New room', 'new'), ...rooms.map(room =>
      new Option(room.name + (drawn.has(room.id) ? '' : ' (not drawn yet)'), idValue(room.id))));
    selector.value = id && rooms.some(room => room.id === id) ? idValue(id) : 'new';
    loadChoice();
    dialog.showModal();
    dialog.scrollTop = 0;
  }

  trigger.onclick = () => open();
  selector.onchange = loadChoice;
  for (const field of [name, x, y, width, height]) field.oninput = update;
  remove.onclick = () => { removing = !removing; update(); };
  canvas.onclick = event => {
    if (removing || stale || saving) return;
    const point = pointOnImage(event.clientX, event.clientY, canvas.getBoundingClientRect());
    if (!point) return;
    const w = width.valueAsNumber;
    const h = height.valueAsNumber;
    if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) ||
        w < minRoomSize || h < minRoomSize || w > artboardWidth || h > artboardHeight) return;
    x.value = String(Math.min(Math.round(point.x * artboardWidth), artboardWidth - w));
    y.value = String(Math.min(Math.round(point.y * artboardHeight), artboardHeight - h));
    update();
  };
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (saving) event.preventDefault(); };
  dialog.onclose = () => {
    if (dialog.open) return;
    before = null;
    const source = openedFromRoom
      ? Array.from(document.querySelectorAll<HTMLButtonElement>('[data-sketch-room]'))
        .find(button => button.dataset.sketchRoom === openedFromRoom)
      : null;
    (source ?? trigger).focus();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving || confirm.disabled || !before) return;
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
    openedFromRoom = edit.roomId;
    dialog.close();
    committed(next);
  };
  return open;
}
