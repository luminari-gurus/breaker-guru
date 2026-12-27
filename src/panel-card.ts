import { roomChoices } from './labels.js';
import type { Breaker, Directory } from './model.js';
import { panelLayout, type PanelSlot } from './panel-layout.js';
import { printedDevices, type PrintedDevice } from './panel-print.js';
import { orderedPositions } from './query.js';
import { labelsMatchSlots } from './panel-edit.js';

const maxCardDevices = 6;

export type CardArea = { area: string; devices: { name: string; inferred: boolean }[] };
export type CardCircuit = {
  label: string;
  amps: number | null;
  /** The earlier slot that already lists this circuit's devices. */
  listedAt: number | null;
  areas: CardArea[];
  moreDevices: number;
  /** How many of moreDevices have inferred links. */
  moreInferred: number;
};
export type CardSlot =
  | { kind: 'circuit'; slots: number[]; suggested: boolean; enteredLabels: string[] | null; circuit: CardCircuit }
  | { kind: 'empty' | 'conflict' | 'blank'; slots: number[] }
  | { kind: 'none' };
export type CardRow =
  // A null side is covered by the linked pair that starts in the row above.
  | { kind: 'pair'; odd: CardSlot | null; even: CardSlot | null }
  | { kind: 'gap'; from: number; through: number };
export type PanelCard = {
  panel: string;
  location: string | null;
  slotCount: number | null;
  rows: CardRow[];
  others: { enteredLabels: string[]; circuit: CardCircuit }[];
  unassigned: number;
  inferred: number;
};

function areasOf(devices: PrintedDevice[], showFloor: boolean): CardArea[] {
  const areas = new Map<string, CardArea>();
  for (const { name, floor, room, confidence } of devices) {
    const area = room === null ? floor : showFloor ? room + ' · ' + floor : room;
    const entry = areas.get(area) ?? { area, devices: [] };
    entry.devices.push({ name, inferred: confidence === 'Inferred' });
    areas.set(area, entry);
  }
  return [...areas.values()];
}

// Like panelPrintProjection, this is the entire allowlist for the card.
export function panelCardProjection(directory: Directory): PanelCard {
  const { panel, byBreaker, unassigned, inferred } = printedDevices(directory);
  const { rows, fallback } = panelLayout(directory);
  const showFloor = directory.floors.length > 1;
  const listed = new Map<string, number>();

  const circuit = (breaker: Breaker, slot: number | null): CardCircuit => {
    const base = { label: breaker.name, amps: breaker.amps };
    const listedAt = listed.get(breaker.id);
    if (listedAt !== undefined) return { ...base, listedAt, areas: [], moreDevices: 0, moreInferred: 0 };
    if (slot !== null) listed.set(breaker.id, slot);
    const devices = byBreaker.get(breaker.id) ?? [];
    const shown = devices.slice(0, maxCardDevices);
    const omitted = devices.slice(maxCardDevices);
    return { ...base, listedAt: null, areas: areasOf(shown, showFloor), moreDevices: omitted.length,
      moreInferred: omitted.filter(device => device.confidence === 'Inferred').length };
  };
  const cardSlot = (slot: PanelSlot | null): CardSlot | null => {
    if (!slot) return { kind: 'none' };
    if (slot.kind === 'positioned') {
      if (slot.position !== slot.slots[0]) return null;
      return { kind: 'circuit', slots: [...slot.slots], suggested: false,
        enteredLabels: labelsMatchSlots(slot.breaker) ? null : orderedPositions(slot.breaker),
        circuit: circuit(slot.breaker, slot.position) };
    }
    if (slot.kind === 'recorded') {
      return { kind: 'circuit', slots: [slot.position], suggested: true, enteredLabels: null,
        circuit: circuit(slot.entry.breaker, slot.position) };
    }
    return { kind: slot.kind, slots: [slot.position] };
  };

  const cardRows = rows.map((row): CardRow => row.kind === 'gap' ? row
    : { kind: 'pair', odd: cardSlot(row.odd), even: cardSlot(row.even) });
  const unplaced = new Map<string, { breaker: Breaker; labels: string[] }>();
  for (const { breaker, label } of fallback) {
    const entry = unplaced.get(breaker.id) ?? { breaker, labels: [] };
    entry.labels.push(label);
    unplaced.set(breaker.id, entry);
  }
  const location = directory.panelSettings?.roomId
    ? roomChoices(directory).find(choice => choice.id === directory.panelSettings?.roomId)?.label ?? null
    : null;
  return {
    panel,
    location,
    slotCount: directory.panelSettings?.slotCount ?? null,
    rows: cardRows,
    others: [...unplaced.values()].map(({ breaker, labels }) => ({ enteredLabels: labels, circuit: circuit(breaker, null) })),
    unassigned, inferred,
  };
}
