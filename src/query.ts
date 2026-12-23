import type { Breaker, Directory, Point } from './model.js';

export const confidenceOf = (point: Point) => point.assignment?.confidence ?? 'unassigned';
export const textOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export const byName = <T extends { name: string; id: string }>(a: T, b: T) =>
  textOrder.compare(a.name, b.name) || textOrder.compare(a.id, b.id);
export const orderedPositions = (breaker: Breaker) => [...breaker.positions].sort(textOrder.compare);
export const byBreakerPosition = (a: Breaker, b: Breaker) =>
  textOrder.compare(orderedPositions(a)[0]!, orderedPositions(b)[0]!) || byName(a, b);
export const breakerName = (breaker: Breaker) => orderedPositions(breaker).join(', ') + ' · ' + breaker.name;
const confidenceOrder = { verified: 0, inferred: 1, unassigned: 2 };

/** Matches text containing every whitespace-separated term, in any order and case. */
export function textMatcher(search: string) {
  const terms = search.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return (value: string) => {
    const haystack = value.toLowerCase();
    return terms.every(term => haystack.includes(term));
  };
}

export type Sort = 'name' | 'room' | 'slot' | 'kind' | 'confidence';
export type Filters = { text: string; floor: string; room: string; kind: string; circuit: string; confidence: string; sort: Sort };

function knownFirst(a: string | undefined, b: string | undefined) {
  if (a === undefined) return b === undefined ? 0 : 1;
  if (b === undefined) return -1;
  return textOrder.compare(a, b);
}

export function query(directory: Directory, filters: Filters): Point[] {
  const rooms = new Map(directory.rooms.map(room => [room.id, room.name]));
  const floors = new Map(directory.floors.map(floor => [floor.id, floor.name]));
  const breakers = new Map(directory.breakers.map(breaker => [breaker.id, breaker]));
  const locate = (point: Point) => breakers.get(point.assignment?.breakerId ?? '');
  const roomName = (point: Point) => rooms.get(point.roomId ?? '');
  const position = (point: Point) => {
    const breaker = locate(point);
    return breaker ? orderedPositions(breaker)[0] : undefined;
  };
  const matches = textMatcher(filters.text);
  return directory.points.filter(point => {
    const breaker = locate(point);
    const confidence = confidenceOf(point);
    const haystack = [point.name, point.kind, roomName(point), floors.get(point.floorId),
      breaker && breakerName(breaker), breaker?.panelLabel, confidence].join(' ');
    return (!filters.floor || point.floorId === filters.floor) &&
      (!filters.room || (point.roomId ?? 'none') === filters.room) &&
      (!filters.kind || point.kind === filters.kind) &&
      (!filters.circuit || (point.assignment?.breakerId ?? 'none') === filters.circuit) &&
      (!filters.confidence || confidence === filters.confidence) &&
      matches(haystack);
  }).sort((a, b) => {
    let order = 0;
    switch (filters.sort) {
      case 'room': order = knownFirst(roomName(a), roomName(b)); break;
      case 'slot': order = knownFirst(position(a), position(b)); break;
      case 'kind': order = textOrder.compare(a.kind, b.kind); break;
      case 'confidence': order = confidenceOrder[confidenceOf(a)] - confidenceOrder[confidenceOf(b)];
    }
    return order || byName(a, b);
  });
}
