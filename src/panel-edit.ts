import { validate, type Breaker, type Directory } from './model.js';
import { panelLayout } from './panel-layout.js';
import { panelSlotLimit, validPhysicalSlots, type PhysicalSlots } from './panel-positions.js';
import { indexedArrayOnly } from './record-shape.js';

export type PanelEdit =
  | { kind: 'breaker'; breakerId: string; slots: PhysicalSlots | null }
  | { kind: 'empty'; slot: number; marked: boolean };

/** Whole-number labels as slots, in order, or null when any label is not one. */
function labelSlots(breaker: Breaker) {
  return breaker.positions.every(label => /^[0-9]+$/.test(label))
    ? [...new Set(breaker.positions.map(Number))].sort((a, b) => a - b) : null;
}

/** Whether the entered labels name exactly the recorded slots. */
export const labelsMatchSlots = (breaker: Breaker) =>
  labelSlots(breaker)?.join(',') === (breaker.physicalSlots ?? []).join(',');

/** A starting point for recording a breaker at a slot. The user still reviews and saves it. */
export function proposedSlots(directory: Directory, breaker: Breaker, slot: number): PhysicalSlots {
  const limit = panelSlotLimit(directory);
  const usable = (slots: number[]): slots is PhysicalSlots => validPhysicalSlots(slots, limit) &&
    slots.every(item => item === slot || !(directory.recordedEmptySlots?.includes(item) ||
      directory.breakers.some(other => other.id !== breaker.id && other.physicalSlots?.includes(item))));
  const labels = labelSlots(breaker);
  if (labels?.length === 2 && labels.includes(slot) && usable(labels)) return labels;
  if (breaker.physicalSlots?.length === 2) {
    for (const moved of [[slot, slot + 2], [slot - 2, slot]]) if (usable(moved)) return moved;
  }
  return [slot];
}

/** Slots showing or claimed by this breaker now that would stop being so once it is recorded at the given slots. */
export function vacatedSlots(directory: Directory, breakerId: string, slots: PhysicalSlots) {
  const breaker = directory.breakers.find(item => item.id === breakerId);
  // Once a breaker has recorded slots, the layout no longer reads its labels.
  const labels = breaker && !breaker.physicalSlots ? breaker.positions.map(Number) : [];
  const shown = panelLayout(directory).rows.flatMap(row => row.kind === 'pair' ? [row.odd, row.even] : [])
    .filter(slot => slot?.kind === 'recorded' ? slot.entry.breaker.id === breakerId
      : slot?.kind === 'positioned' ? slot.breaker.id === breakerId
        // The breaker is one of several listed for a contested slot.
        : slot?.kind === 'conflict' && labels.includes(slot.position))
    .map(slot => slot!.position);
  return shown.filter(position => !slots.includes(position)).sort((a, b) => a - b);
}

export function previewPanelEdit(directory: Directory, edit: PanelEdit) {
  const noChange = { next: null, displaced: [] };
  const empty = directory.recordedEmptySlots ?? [];
  const limit = panelSlotLimit(directory);
  const rejectOccupied = (slot: number, except?: string) => {
    const occupying = directory.breakers.find(breaker => breaker.id !== except && breaker.physicalSlots?.includes(slot));
    if (occupying) throw new Error('Slot ' + slot + ' is already recorded for ' + occupying.name + '. Clear or move that breaker first.');
    if (empty.includes(slot) && edit.kind === 'breaker') {
      throw new Error('Slot ' + slot + ' is marked empty. Clear the empty mark first.');
    }
  };
  let next: Directory;
  if (edit.kind === 'breaker') {
    const breaker = directory.breakers.find(item => item.id === edit.breakerId);
    if (!breaker) throw new Error('Choose an existing breaker.');
    if (edit.slots && !validPhysicalSlots(edit.slots, limit)) {
      throw new Error('Enter a slot from 1 to ' + limit + (limit >= 3
        ? ', or start a linked pair from 1 to ' + (limit - 2) + '.'
        : '. This panel is too small for a linked pair.'));
    }
    if ((breaker.physicalSlots ?? []).join(',') === (edit.slots ?? []).join(',')) return noChange;
    // IndexedDB can preserve non-index fields attached to the breaker array.
    // Mapping to a new array would silently discard those unknown fields.
    if (!indexedArrayOnly(directory.breakers)) {
      throw new Error('This workspace contains breaker data this version cannot safely edit. Open a version that supports it.');
    }
    edit.slots?.forEach(slot => rejectOccupied(slot, breaker.id));
    const { physicalSlots: _old, ...unchanged } = breaker;
    const placed = edit.slots ? { ...unchanged, physicalSlots: [...edit.slots] as PhysicalSlots } : unchanged;
    next = { ...directory, breakers: directory.breakers.map(item => item.id === breaker.id ? placed : item) };
  } else {
    if (!Number.isInteger(edit.slot) || edit.slot < 1 || edit.slot > limit) {
      throw new Error('Enter a slot from 1 to ' + limit + '.');
    }
    if (empty.includes(edit.slot) === edit.marked) return noChange;
    if (edit.marked) rejectOccupied(edit.slot);
    const remaining = edit.marked ? [...empty, edit.slot].sort((a, b) => a - b) : empty.filter(slot => slot !== edit.slot);
    const { recordedEmptySlots: _old, ...unchanged } = directory;
    next = remaining.length ? { ...unchanged, recordedEmptySlots: remaining } : unchanged;
  }
  validate(next);
  const key = ({ breaker, label }: { breaker: { id: string }; label: string }) => JSON.stringify([breaker.id, label]);
  const before = new Set(panelLayout(directory).fallback.filter(item => item.reason === 'explicit').map(key));
  const displaced = panelLayout(next).fallback.filter(item => item.reason === 'explicit' && !before.has(key(item)));
  return { next, displaced };
}
