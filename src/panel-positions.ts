import type { Directory } from './model.js';
import { indexedArrayOnly } from './record-shape.js';

// The supported display range is not a claim about the actual panel capacity.
export const maxLayoutPosition = 42;
export type PhysicalSlots = [number] | [number, number];

type PanelRecords = Pick<Directory, 'breakers' | 'recordedEmptySlots'>;

const isSlot = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maxLayoutPosition;

export const hasPanelPositions = (records: PanelRecords) =>
  Object.hasOwn(records, 'recordedEmptySlots') || records.breakers.some(breaker => Object.hasOwn(breaker, 'physicalSlots'));

export const validRecordedEmptySlots = (slots: unknown): slots is number[] =>
  Array.isArray(slots) && slots.length > 0 && slots.length <= maxLayoutPosition &&
  indexedArrayOnly(slots) && slots.every(isSlot);

export const validPhysicalSlots = (slots: unknown): slots is PhysicalSlots =>
  Array.isArray(slots) && (slots.length === 1 || slots.length === 2) &&
  indexedArrayOnly(slots) && slots.every(isSlot) && (slots.length === 1 || slots[1] === slots[0]! + 2);

export function validatePanelPositions(records: PanelRecords) {
  const used = new Set<number>();
  const claim = (position: number) => {
    if (used.has(position)) throw new Error('Panel slot ' + position + ' is already recorded for a breaker or marked empty.');
    used.add(position);
  };
  if (Object.hasOwn(records, 'recordedEmptySlots')) {
    if (!validRecordedEmptySlots(records.recordedEmptySlots)) {
      throw new Error('Recorded empty positions must be whole-number slots from 1 to ' + maxLayoutPosition + '.');
    }
    records.recordedEmptySlots.forEach(claim);
  }
  for (const breaker of records.breakers) {
    if (!Object.hasOwn(breaker, 'physicalSlots')) continue;
    if (!validPhysicalSlots(breaker.physicalSlots)) {
      throw new Error('Choose one physical slot from 1 to ' + maxLayoutPosition + ', or two adjacent slots in the same column.');
    }
    breaker.physicalSlots.forEach(claim);
  }
}
