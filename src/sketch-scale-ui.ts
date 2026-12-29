import { floorLabels } from './labels.js';
import type { Directory } from './model.js';
import { formatLength, parseLength, scaleDepth, type LengthUnit, type SketchScale } from './room-scale.js';
import { scaleWidthFor, setSketchScale } from './sketch-scale.js';
import { saveSketchScale, StaleEdit } from './storage.js';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const plural = (count: number, one: string) => count + ' ' + one + (count === 1 ? '' : 's');

export function setupSketchScale(current: () => Directory, committed: (next: Directory) => void) {
  const trigger = get<HTMLButtonElement>('set-sketch-scale');
  const floors = get<HTMLSelectElement>('plan-floor');
  const dialog = get<HTMLDialogElement>('sketch-scale-editor');
  const form = dialog.querySelector('form')!;
  const fields = form.querySelector('fieldset')!;
  const unit = get<HTMLSelectElement>('sketch-scale-unit');
  const text = get<HTMLInputElement>('sketch-scale-width');
  const remove = get<HTMLButtonElement>('sketch-scale-remove');
  const cancel = get<HTMLButtonElement>('sketch-scale-cancel');
  const confirm = get<HTMLButtonElement>('sketch-scale-save');
  const preview = get('sketch-scale-preview');
  const error = get('sketch-scale-error');
  let before: Directory;
  let floorId = '';
  // Kept apart from the text, so showing it in another unit does not round it.
  let entered: number | null = null;
  let removing = false;
  let saving = false;
  let stale = false;

  const sketch = () => before.floors.find(floor => floor.id === floorId)?.sketch;

  function review(): { scale: SketchScale | null } | null {
    preview.textContent = error.textContent = '';
    confirm.disabled = true;
    const drawing = sketch();
    if (stale || current().revision !== before.revision || floors.value !== floorId || !drawing) {
      stale = true;
      error.textContent = 'Not saved. The workspace or selected floor changed. Cancel and reopen this dialog.';
      return null;
    }
    const saved = drawing.scale;
    fields.disabled = saving || removing;
    remove.hidden = !saved;
    remove.textContent = removing ? 'Keep the scale' : 'Remove scale…';
    confirm.textContent = removing ? 'Remove scale' : 'Save floor scale';
    if (removing) {
      const recorded = drawing.rooms.filter(room => room.size).length;
      preview.textContent = 'The drawing stays as it is, without real sizes. ' +
        (recorded ? 'This deletes the recorded dimensions of ' + plural(recorded, 'room') + '.' : 'No recorded dimensions are lost.');
      confirm.disabled = saving;
      return { scale: null };
    }
    if (entered === null) {
      if (text.value.trim()) error.textContent = 'Enter a length such as 40 ft, 40 ft 6 in or 12.5 m.';
      return null;
    }
    const scale: SketchScale = { unit: unit.value as LengthUnit, width: saved ? entered : scaleWidthFor(drawing, entered) };
    try { setSketchScale(before, floorId, scale); }
    catch (reason) {
      error.textContent = reason instanceof Error ? reason.message : 'Check the floor width.';
      return null;
    }
    const area = 'The drawing area will cover ' + formatLength(scale.width, scale.unit) + ' × ' + formatLength(scaleDepth(scale), scale.unit) + '. ';
    preview.textContent = area + (!saved
      ? 'Nothing moves.' + (drawing.rooms.length ? ' Rooms already drawn get estimated dimensions until you enter or resize them.' : '')
      : scale.width === saved.width ? 'Nothing moves.'
        : 'Rooms and pins are redrawn ' + (scale.width > saved.width ? 'smaller' : 'larger') + ' together and keep their real sizes and layout.');
    confirm.disabled = saving || (scale.width === saved?.width && scale.unit === saved.unit);
    return { scale };
  }

  trigger.onclick = () => {
    if (dialog.open || saving) return;
    if (!get('placement-editor').hidden) {
      get('plan-status').textContent = 'Finish or cancel the pin edit before changing the floor scale.';
      return;
    }
    before = current();
    floorId = floors.value;
    const drawing = sketch();
    if (!drawing) return;
    stale = removing = false;
    const saved = drawing.scale;
    get('sketch-scale-title').textContent = 'Floor scale: ' + floorLabels(before).get(floorId)!;
    get('sketch-scale-width-label').textContent = saved || !drawing.rooms.length
      ? 'Real width of the drawing area' : 'Real width across all drawn rooms';
    get('sketch-scale-help').textContent = saved
      ? 'Use a larger width to make space for more rooms. If the scale itself is wrong, remove it and set it again.'
      : drawing.rooms.length ? 'Measure from the left edge of the leftmost room to the right edge of the rightmost room.'
        : 'Use the overall width of this floor, plus a little space. You can change it later.';
    unit.value = saved?.unit ?? 'ft';
    entered = saved?.width ?? null;
    text.value = saved ? formatLength(saved.width, saved.unit) : '';
    review();
    dialog.showModal();
    dialog.scrollTop = 0;
  };
  text.oninput = () => { entered = parseLength(text.value, unit.value as LengthUnit); review(); };
  unit.onchange = () => {
    if (entered !== null) text.value = formatLength(entered, unit.value as LengthUnit);
    else entered = parseLength(text.value, unit.value as LengthUnit);
    review();
  };
  remove.onclick = () => { removing = !removing; review(); };
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (saving) event.preventDefault(); };
  dialog.onclose = () => { if (!dialog.open) trigger.focus(); };
  form.onsubmit = async event => {
    event.preventDefault();
    if (confirm.disabled || saving) return;
    const change = review();
    if (!change || confirm.disabled) return;
    saving = fields.disabled = remove.disabled = cancel.disabled = confirm.disabled = true;
    let next: Directory;
    try {
      next = await saveSketchScale(before, floorId, change.scale);
    } catch (reason) {
      stale = reason instanceof StaleEdit;
      error.textContent = stale
        ? 'Not saved. The workspace changed in another tab. Cancel, reload and try again.'
        : 'Not saved. ' + (reason instanceof Error && !(reason instanceof DOMException)
          ? reason.message : 'The scale is unchanged. Check browser storage and try again.');
      confirm.disabled = stale;
      return;
    } finally {
      saving = remove.disabled = cancel.disabled = false;
      fields.disabled = removing;
    }
    dialog.close();
    committed(next);
  };
}
