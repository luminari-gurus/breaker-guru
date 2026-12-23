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
export function proposedSlots(breaker: Breaker, slot: number, limit: number): PhysicalSlots {
  const labels = labelSlots(breaker);
  if (labels?.length === 2 && labels.includes(slot) && validPhysicalSlots(labels, limit)) return labels;
  const moved = [slot, slot + 2];
  return breaker.physicalSlots?.length === 2 && validPhysicalSlots(moved, limit) ? moved : [slot];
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
