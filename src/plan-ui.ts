import { floorChoices, floorLabels } from './labels.js';
import { startingFloor } from './house-overview.js';
import { floorSurface, hasPins, setBlankSketch, setFloorPlan, type Directory, type Floor, type ReplacementPolicy } from './model.js';
import { type FloorPlan } from './plan-format.js';
import { normalizePlan } from './plan-image.js';
import { formatLength, scaleDepth } from './room-scale.js';
import { describeRoomSize, rectangleStyle, sketchRoomChoices } from './room-sketch.js';
import { InvalidEdit, saveEdit, StaleEdit } from './storage.js';
import {
  projectWorkspaceBackup, UnsupportedWorkspaceData, workspaceBackupCapacityWarning,
} from './workspace-backup.js';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const dimensions = (plan: FloorPlan) => plan.width + ' × ' + plan.height + ' px';

function imageSlot(id: string) {
  const element = get<HTMLImageElement>(id);
  let source: Blob | null = null;
  let url: string | null = null;
  return (blob: Blob | null) => {
    if (source === blob) return;
    if (url) URL.revokeObjectURL(url);
    source = blob;
    url = blob ? URL.createObjectURL(blob) : null;
    if (url) element.src = url;
    else element.removeAttribute('src');
  };
}

export function setupFloorPlans(
  current: () => Directory,
  committed: (next: Directory) => void,
  mayOpenPreview: () => boolean,
  floorChanged: () => void,
  openSketchEditor: (roomId?: string) => void,
  onRemovePlan: (floorId: string) => void,
) {
  const floors = get<HTMLSelectElement>('plan-floor');
  const choose = get<HTMLButtonElement>('choose-plan');
  const removePlan = get<HTMLButtonElement>('remove-plan');
  const sketchAction = get<HTMLButtonElement>('blank-sketch-action');
  const editSketch = get<HTMLButtonElement>('edit-room-sketch');
  const setScale = get<HTMLButtonElement>('set-sketch-scale');
  const sketchSurface = get('saved-sketch');
  const sketchList = get('sketch-room-list');
  const file = get<HTMLInputElement>('plan-file');
  const preview = get<HTMLDialogElement>('plan-preview');
  const confirm = get<HTMLButtonElement>('plan-confirm');
  const cancel = get<HTMLButtonElement>('plan-cancel');
  const policy = get<HTMLFieldSetElement>('plan-policy');
  const status = get('plan-status');
  const error = get('plan-error');
  const capacityWarning = get('plan-capacity-warning');
  const savedImage = get<HTMLImageElement>('saved-plan');
  const setSavedImage = imageSlot('saved-plan');
  const setOldImage = imageSlot('old-plan-image');
  const setNewImage = imageSlot('new-plan-image');
  let reading = false;
  let sketchSaving = false;
  let saving = false;
  let stale = false;
  let policyBlocked = false;
  let checkingCapacity = false;
  let previewGeneration = 0;
  let readGeneration = 0;
  let pending: { before: Directory; floorId: string; plan: FloorPlan } | null = null;

  function displaySketch(floor: Floor | undefined) {
    const sketch = floor?.sketch;
    sketchSurface.hidden = !sketch;
    sketchList.hidden = !sketch?.rooms.length;
    const list = sketchList.querySelector('ul')!;
    sketchSurface.replaceChildren();
    list.replaceChildren();
    if (!sketch) return;
    const rooms = current().rooms.filter(room => room.floorId === floor.id);
    const named = new Map(sketchRoomChoices(rooms, sketch).map(room => [room.id, room]));
    for (const rectangle of sketch.rooms) {
      const room = named.get(rectangle.roomId);
      const shape = document.createElement('div');
      shape.className = 'sketch-room';
      Object.assign(shape.style, rectangleStyle(rectangle));
      shape.textContent = room?.name ?? '';
      sketchSurface.append(shape);
      const row = document.createElement('li');
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'secondary';
      edit.dataset.sketchRoom = rectangle.roomId;
      edit.textContent = 'Edit rectangle: ' + (room?.label ?? 'Unnamed room');
      edit.onclick = () => openSketchEditor(rectangle.roomId);
      row.append(edit);
      if (sketch.scale) row.append(' ' + describeRoomSize(rectangle, sketch.scale));
      list.append(row);
    }
  }

  function refreshFloor() {
    const directory = current();
    const selected = directory.floors.find(floor => floor.id === floors.value);
    const floorName = selected ? (floorLabels(directory).get(selected.id) ?? selected.name) : '';
    const plan = selected?.plan;
    const sketch = selected?.sketch;
    setSavedImage(plan?.blob ?? null);
    savedImage.hidden = !plan;
    savedImage.alt = plan && selected ? 'Floor plan for ' + floorName : '';
    get('plan-blank').hidden = Boolean(floorSurface(selected));
    const size = get('saved-plan-size');
    size.hidden = !plan;
    size.textContent = plan ? dimensions(plan) : '';
    choose.hidden = Boolean(sketch);
    choose.disabled = !selected || reading || sketchSaving || preview.open || Boolean(sketch);
    choose.textContent = plan ? 'Choose replacement image' : 'Choose floor-plan image';
    removePlan.hidden = !plan;
    removePlan.disabled = !plan || reading || sketchSaving || preview.open;
    get('image-plan-help').hidden = Boolean(sketch);
    get('sketch-plan-help').hidden = !sketch;
    editSketch.hidden = !sketch;
    editSketch.disabled = sketchSaving || reading || preview.open;
    setScale.hidden = !sketch;
    setScale.disabled = editSketch.disabled;
    setScale.textContent = sketch?.scale ? 'Change floor scale' : 'Set floor scale';
    const scale = sketch?.scale;
    const summary = get('sketch-scale-summary');
    summary.hidden = !sketch;
    summary.textContent = scale
      ? 'Drawn to scale: this area covers ' + formatLength(scale.width, scale.unit) + ' × ' + formatLength(scaleDepth(scale), scale.unit) +
        '. Dimensions are your own records, not a survey.'
      : 'Not drawn to scale. Set a floor scale to enter real room dimensions.';
    const canRemoveSketch = selected && sketch && !sketch.rooms.length && !hasPins(current(), selected.id);
    sketchAction.hidden = Boolean(plan || (sketch && !canRemoveSketch));
    sketchAction.disabled = !selected || sketchSaving || reading || preview.open;
    sketchAction.textContent = sketch ? 'Remove empty room sketch' : 'Start blank room sketch';
    displaySketch(selected);
  }

  function sync() {
    const selected = floors.value;
    floors.replaceChildren(...floorChoices(current()).map(floor => new Option(floor.label, floor.id)));
    const known = current().floors.some(floor => floor.id === selected);
    floors.value = known ? selected : startingFloor(current().floors)?.id ?? '';
    floors.disabled = false;
    refreshFloor();
    floorChanged();
  }

  function choice(): ReplacementPolicy | null {
    const value = policy.querySelector<HTMLInputElement>('input:checked')?.value;
    return value === 'clear' || value === 'keep' ? value : null;
  }

  function refreshConfirm() {
    confirm.disabled = stale || policyBlocked || saving || checkingCapacity || (!policy.hidden && choice() === null);
  }

  function proposedPlanDirectory(
    before: Directory, floorId: string, plan: FloorPlan, selectedPolicy: ReplacementPolicy | null,
  ) {
    const floor = before.floors.find(record => record.id === floorId);
    return setFloorPlan(before, floorId, plan, floor?.plan ? selectedPolicy ?? 'keep' : null);
  }

  async function refreshCapacityWarning() {
    if (!pending) return;
    const generation = ++previewGeneration;
    const { before, floorId, plan } = pending;
    checkingCapacity = true;
    capacityWarning.textContent = '';
    if (!stale) {
      policyBlocked = false;
      error.textContent = '';
    }
    refreshConfirm();
    try {
      const projection = await projectWorkspaceBackup(proposedPlanDirectory(before, floorId, plan, choice()));
      if (generation !== previewGeneration || !pending || !preview.open) return;
      capacityWarning.textContent = workspaceBackupCapacityWarning(projection) ?? '';
      if (generation !== previewGeneration || !pending || !preview.open) capacityWarning.textContent = '';
      policyBlocked = false;
    } catch (reason) {
      if (generation !== previewGeneration || !pending || !preview.open) return;
      if (reason instanceof UnsupportedWorkspaceData) return;
      if (reason instanceof Error && /cannot safely/.test(reason.message)) {
        error.textContent = reason.message;
        policyBlocked = true;
        return;
      }
      error.textContent = 'Could not check full-backup capacity. Cancel and choose the image again.';
      stale = true;
    } finally {
      if (generation === previewGeneration) {
        checkingCapacity = false;
        refreshConfirm();
      }
    }
  }

  floors.onchange = () => { status.textContent = ''; refreshFloor(); floorChanged(); };
  choose.onclick = () => { file.value = ''; file.click(); };
  removePlan.onclick = () => {
    if (reading || sketchSaving || preview.open || !mayOpenPreview()) return;
    if (!get('placement-editor').hidden) {
      status.textContent = 'Finish or cancel the pin edit before removing this floor-plan image.';
      return;
    }
    const floor = current().floors.find(record => record.id === floors.value);
    if (!floor?.plan) return;
    status.textContent = '';
    onRemovePlan(floor.id);
  };
  sketchAction.onclick = async () => {
    if (sketchSaving || reading || preview.open) return;
    if (!get('placement-editor').hidden) {
      status.textContent = 'Finish or cancel the pin edit before removing this sketch.';
      return;
    }
    const before = current();
    const floor = before.floors.find(record => record.id === floors.value);
    if (!floor) return;
    const create = !floor.sketch;
    let next: Directory;
    sketchSaving = sketchAction.disabled = choose.disabled = removePlan.disabled = true;
    status.textContent = '';
    try {
      next = await saveEdit(before, current => setBlankSketch(current, floor.id, create));
    } catch (reason) {
      status.textContent = 'Not saved. ' + (reason instanceof StaleEdit
        ? 'The directory changed in another tab. Reload before editing again.'
        : reason instanceof InvalidEdit ? reason.message
        : 'The selected floor is unchanged. Check browser storage or choose a different floor.');
      return;
    } finally {
      sketchSaving = false;
      refreshFloor();
    }
    committed(next);
    status.textContent = create ? 'Blank room sketch saved in this browser.' : 'Empty room sketch removed.';
    if (!sketchAction.hidden) sketchAction.focus();
  };
  file.onchange = async () => {
    const selected = file.files?.[0];
    file.value = '';
    if (!selected || reading || sketchSaving || preview.open) return;
    const before = current();
    const floor = before.floors.find(item => item.id === floors.value);
    if (!floor || floor.sketch) return;
    const readId = ++readGeneration;
    reading = choose.disabled = removePlan.disabled = sketchAction.disabled = true;
    status.textContent = 'Processing the floor-plan image locally…';
    try {
      const plan = await normalizePlan(selected);
      if (!mayOpenPreview()) {
        throw new Error('Finish or cancel the open editor or confirmation, then choose the image again.');
      }
      if (current().revision !== before.revision || floors.value !== floor.id) {
        throw new Error('The directory or selected floor changed. Choose the image again.');
      }
      pending = { before, floorId: floor.id, plan };
      stale = false;
      policyBlocked = false;
      error.textContent = '';
      status.textContent = '';
      const floorName = floorLabels(before).get(floor.id) ?? floor.name;
      get('plan-preview-title').textContent = (floor.plan ? 'Replace floor plan: ' : 'Add floor plan: ') + floorName;
      get('old-plan').hidden = !floor.plan;
      get('old-plan-caption').textContent = floor.plan ? 'Current · ' + dimensions(floor.plan) : '';
      get('new-plan-caption').textContent = 'New · ' + dimensions(plan);
      setOldImage(floor.plan?.blob ?? null);
      setNewImage(plan.blob);
      policy.hidden = !floor.plan;
      policy.disabled = false;
      policy.querySelectorAll<HTMLInputElement>('input').forEach(input => { input.checked = false; });
      confirm.textContent = floor.plan ? 'Replace floor plan' : 'Save floor plan';
      checkingCapacity = true;
      refreshConfirm();
      preview.showModal();
      get('plan-preview-title').focus({ preventScroll: true });
      preview.scrollTop = 0;
      // Image processing is finished once the preview is open. Clear reading
      // before the capacity projection so Cancel/Escape can restore controls
      // immediately, even if that projection is still running.
      reading = false;
      refreshFloor();
      await refreshCapacityWarning();
    } catch (reason) {
      status.textContent = 'Not saved. ' + (reason instanceof Error ? reason.message : 'Could not read this image.');
      if (!preview.open) { setOldImage(null); setNewImage(null); pending = null; }
    } finally {
      if (readId === readGeneration) {
        reading = false;
        refreshFloor();
      }
    }
  };

  policy.onchange = () => { refreshConfirm(); void refreshCapacityWarning(); };
  cancel.onclick = () => preview.close();
  preview.oncancel = event => { if (saving) event.preventDefault(); };
  preview.onclose = () => {
    previewGeneration += 1;
    pending = null;
    checkingCapacity = false;
    policyBlocked = false;
    reading = false;
    capacityWarning.textContent = '';
    setOldImage(null);
    setNewImage(null);
    refreshFloor();
    if (!choose.hidden) choose.focus();
  };
  preview.querySelector('form')!.onsubmit = async event => {
    event.preventDefault();
    if (saving || !pending || confirm.disabled) return;
    const { before, floorId, plan } = pending;
    const selectedPolicy = choice();
    saving = confirm.disabled = cancel.disabled = policy.disabled = true;
    error.textContent = '';
    let next: Directory;
    try {
      next = await saveEdit(before, current => setFloorPlan(current, floorId, plan, selectedPolicy));
    } catch (reason) {
      stale = reason instanceof StaleEdit;
      error.textContent = stale
        ? 'Not saved. The directory changed in another tab. Cancel, reload, and choose the image again.'
        : reason instanceof InvalidEdit ? 'Not saved. ' + reason.message
        : 'Not saved. The current floor plan and directory are unchanged. Check available storage and try again.';
      return;
    } finally {
      saving = cancel.disabled = policy.disabled = false;
      refreshConfirm();
    }
    committed(next);
    status.textContent = 'Floor plan saved in this browser.';
    preview.close();
  };
  return {
    sync,
    currentFloor: () => floors.value,
    /** Work on the current floor that a floor change from outside the map would interrupt. */
    floorInUse: (): 'reading' | 'saving' | 'editing' | null =>
      reading ? 'reading' : floors.disabled ? 'saving' : get('placement-editor').hidden ? null : 'editing',
    showFloor(id: string) {
      if (floors.value !== id && current().floors.some(floor => floor.id === id)) {
        floors.value = id;
        refreshFloor();
        floorChanged();
      }
    },
  };
}
