import type { Directory } from './model.js';
import { validPlacement, type Placement } from './placement.js';
import { exactKeys, indexedArrayOnly } from './record-shape.js';

// Existing workspaces have an adaptive 42-position view, not an inferred size.
export const maxLayoutPosition = 42;
export const maxConfiguredSlots = 84;
/** The pin sits on the assigned room's floor, so it cannot outlive that assignment. */
export type PanelSettings = { roomId: string | null; slotCount: number | null; placement?: Placement };
export type PhysicalSlots = [number] | [number, number];

type PanelRecords = Pick<Directory, 'breakers' | 'recordedEmptySlots' | 'panelSettings'>;

const isSlot = (value: unknown, limit: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= limit;

export const panelSlotLimit = (records: Pick<Directory, 'panelSettings'>) =>
  records.panelSettings?.slotCount ?? maxLayoutPosition;

export function validPanelSettings(value: unknown): value is PanelSettings {
  const placed = value !== null && typeof value === 'object' && Object.hasOwn(value, 'placement');
  if (!exactKeys(value, ['roomId', 'slotCount', ...(placed ? ['placement'] : [])])) return false;
  const { roomId, slotCount, placement } = value as PanelSettings;
  if (placed && (roomId === null || !exactKeys(placement, ['x', 'y']) || !validPlacement(placement))) return false;
  return (roomId === null || (typeof roomId === 'string' && roomId.length > 0 && roomId.length <= 64)) &&
    (slotCount === null || isSlot(slotCount, maxConfiguredSlots));
}

export const panelRoom = (records: Pick<Directory, 'rooms' | 'panelSettings'>) =>
  records.rooms.find(room => room.id === records.panelSettings?.roomId);

/** Clears the panel pin when it is on this floor. Its room and slots stay recorded. */
export function clearPanelPinOn(directory: Directory, floorId: string): Directory {
  if (!directory.panelSettings?.placement || panelRoom(directory)?.floorId !== floorId) return directory;
  const { placement: _pin, ...panelSettings } = directory.panelSettings;
  return { ...directory, panelSettings };
}

export const hasPanelPositions = (records: PanelRecords) =>
  Object.hasOwn(records, 'recordedEmptySlots') || records.breakers.some(breaker => Object.hasOwn(breaker, 'physicalSlots'));

export const validRecordedEmptySlots = (slots: unknown, limit = maxLayoutPosition): slots is number[] =>
  Array.isArray(slots) && slots.length > 0 && slots.length <= limit &&
  indexedArrayOnly(slots) && slots.every(slot => isSlot(slot, limit));

export const validPhysicalSlots = (slots: unknown, limit = maxLayoutPosition): slots is PhysicalSlots =>
  Array.isArray(slots) && (slots.length === 1 || slots.length === 2) &&
  indexedArrayOnly(slots) && slots.every(slot => isSlot(slot, limit)) &&
  (slots.length === 1 || slots[1] === slots[0]! + 2);

export function validatePanelPositions(records: PanelRecords) {
  const limit = panelSlotLimit(records);
  const used = new Set<number>();
  const claim = (position: number) => {
    if (used.has(position)) throw new Error('Panel slot ' + position + ' is already recorded for a breaker or marked empty.');
    used.add(position);
  };
  if (Object.hasOwn(records, 'recordedEmptySlots')) {
    if (!validRecordedEmptySlots(records.recordedEmptySlots, limit)) {
      throw new Error('Recorded empty positions must be whole-number slots from 1 to ' + limit + '.');
    }
    records.recordedEmptySlots.forEach(claim);
  }
  for (const breaker of records.breakers) {
    if (!Object.hasOwn(breaker, 'physicalSlots')) continue;
    if (!validPhysicalSlots(breaker.physicalSlots, limit)) {
      throw new Error('Choose one physical slot from 1 to ' + limit + ', or two adjacent slots in the same column.');
    }
    breaker.physicalSlots.forEach(claim);
  }
}
