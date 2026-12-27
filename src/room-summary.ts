import type { Directory } from './model.js';
import { byBreakerPosition } from './query.js';

export type RoomCircuitLink = {
  breakerId: string;
  deviceCount: number;
};

export type RoomSummary = {
  roomId: string;
  floorId: string;
  deviceCount: number;
  unassignedCount: number;
  circuits: RoomCircuitLink[];
  panelRoom: boolean;
};

/**
 * Counts recorded devices, circuits, and unassigned links for one room.
 * Sketch rectangles, pins, and floor-plan images are ignored.
 */
export function summarizeRoom(
  directory: Pick<Directory, 'points' | 'breakers' | 'rooms'> & {
    panelSettings?: Directory['panelSettings'];
  },
  roomId: string,
): RoomSummary | null {
  const room = directory.rooms.find(item => item.id === roomId);
  if (!room) return null;
  const devices = directory.points.filter(point => point.roomId === roomId);
  const knownBreakers = new Set(directory.breakers.map(breaker => breaker.id));
  const counts = new Map<string, number>();
  let unassignedCount = 0;
  for (const point of devices) {
    const breakerId = point.assignment?.breakerId;
    if (!breakerId || !knownBreakers.has(breakerId)) {
      unassignedCount++;
      continue;
    }
    counts.set(breakerId, (counts.get(breakerId) ?? 0) + 1);
  }
  const circuits = [...directory.breakers]
    .filter(breaker => counts.has(breaker.id))
    .sort(byBreakerPosition)
    .map(breaker => ({ breakerId: breaker.id, deviceCount: counts.get(breaker.id)! }));
  return {
    roomId,
    floorId: room.floorId,
    deviceCount: devices.length,
    unassignedCount,
    circuits,
    panelRoom: directory.panelSettings?.roomId === roomId,
  };
}

export function roomSummaries(
  directory: Pick<Directory, 'points' | 'breakers' | 'rooms'> & {
    panelSettings?: Directory['panelSettings'];
  },
): Map<string, RoomSummary> {
  const summaries = new Map<string, RoomSummary>();
  for (const room of directory.rooms) {
    const summary = summarizeRoom(directory, room.id);
    if (summary) summaries.set(room.id, summary);
  }
  return summaries;
}

export function roomSummaryText(summary: RoomSummary): string {
  const devices = summary.deviceCount === 1 ? '1 device' : summary.deviceCount + ' devices';
  const circuits = summary.circuits.length === 1 ? '1 circuit' : summary.circuits.length + ' circuits';
  return devices + ' · ' + circuits + ' · ' + summary.unassignedCount + ' unassigned';
}
