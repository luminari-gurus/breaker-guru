import { mainPanel, type Directory, type DeviceKind } from './model.js';
import { byName, orderedPositions, textOrder } from './query.js';

export type PrintedDevice = {
  name: string;
  kind: DeviceKind;
  floor: string;
  room: string | null;
  confidence: 'Inferred' | 'Verified';
};

export type PrintedBreaker = {
  positions: string[];
  label: string;
  panelLabel: string | null;
  amps: number | null;
  poles: number | null;
  devices: PrintedDevice[];
};

export type PrintedDirectory = {
  panel: string;
  breakers: PrintedBreaker[];
  unassigned: number;
  inferred: number;
};

// The only device fields any printout may use, in print order by breaker.
export function printedDevices(directory: Directory) {
  const floors = new Map(directory.floors.map(floor => [floor.id, floor.name]));
  const rooms = new Map(directory.rooms.map(room => [room.id, room.name]));
  const byBreaker = new Map<string, PrintedDevice[]>();
  let unassigned = 0;
  let inferred = 0;
  for (const point of directory.points) {
    if (!point.assignment) {
      unassigned++;
      continue;
    }
    if (point.assignment.confidence === 'inferred') inferred++;
    const entries = byBreaker.get(point.assignment.breakerId) ?? [];
    entries.push({
      name: point.name, kind: point.kind,
      floor: floors.get(point.floorId) ?? 'Floor not recorded',
      room: point.roomId ? rooms.get(point.roomId) ?? null : null,
      confidence: point.assignment.confidence === 'verified' ? 'Verified' : 'Inferred',
    });
    byBreaker.set(point.assignment.breakerId, entries);
  }
  for (const entries of byBreaker.values()) {
    entries.sort((a, b) =>
      textOrder.compare(a.floor, b.floor) || textOrder.compare(a.room ?? '', b.room ?? '') ||
      textOrder.compare(a.name, b.name) || textOrder.compare(a.kind, b.kind) ||
      textOrder.compare(a.confidence, b.confidence));
  }
  return { panel: mainPanel.name, byBreaker, unassigned, inferred };
}

// This is the entire print allowlist. Do not pass a workspace, a device
// record, or markup to the renderer; those include non-printable fields.
export function panelPrintProjection(directory: Directory): PrintedDirectory {
  const { panel, byBreaker, unassigned, inferred } = printedDevices(directory);
  const breakers = directory.breakers.filter(breaker => breaker.panelId === mainPanel.id)
    .map(breaker => ({ ...breaker, printPositions: orderedPositions(breaker) }))
    .sort((a, b) => textOrder.compare(a.printPositions[0]!, b.printPositions[0]!) || byName(a, b))
    .map(breaker => ({
      positions: breaker.printPositions, label: breaker.name, panelLabel: breaker.panelLabel,
      amps: breaker.amps, poles: breaker.poles,
      devices: byBreaker.get(breaker.id) ?? [],
    }));
  return { panel, breakers, unassigned, inferred };
}
