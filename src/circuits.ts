import type { Directory } from './model.js';
import { byName, query, type Filters } from './query.js';

export type Selection = { kind: 'breaker' | 'device'; id: string } | null;

export function resolveSelection(directory: Directory, selection: Selection) {
  const point = selection?.kind === 'device' ? directory.points.find(item => item.id === selection.id) : undefined;
  const breakerId = selection?.kind === 'breaker' ? selection.id : point?.assignment?.breakerId;
  const breaker = directory.breakers.find(item => item.id === breakerId);
  return { point, breaker };
}

/** A pressed circuit button clears the resolved circuit, including when a linked device is selected. */
export function toggleCircuitSelection(directory: Directory, selection: Selection, breakerId: string): Selection {
  return resolveSelection(directory, selection).breaker?.id === breakerId ? null : { kind: 'breaker', id: breakerId };
}

export function circuitView(directory: Directory, selection: Selection, filters: Filters, floorId: string) {
  const { point, breaker } = resolveSelection(directory, selection);
  const visible = new Set(query(directory, filters).map(item => item.id));
  const linked = breaker ? directory.points.filter(item => item.assignment?.breakerId === breaker.id) : [];
  const floors = [...directory.floors].sort(byName).map(floor => {
    const devices = linked.filter(item => item.floorId === floor.id);
    return {
      id: floor.id, name: floor.name, placed: devices.filter(item => item.placement).length,
      unplaced: devices.filter(item => !item.placement).length,
      shown: devices.filter(item => item.placement && visible.has(item.id)).length,
    };
  });
  return {
    point, breaker, visible, linked,
    floors,
    floor: floors.find(item => item.id === floorId),
    currentPoints: directory.points.filter(item => item.floorId === floorId),
  };
}
