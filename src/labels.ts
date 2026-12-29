import type { Directory } from './model.js';
import { byName, textOrder } from './query.js';

export const unassignedRoomLabel = 'No room';

const labelKey = (label: string) =>
  label.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLocaleLowerCase('en');

export const stableByName = <T extends { id: string; name: string }>(a: T, b: T) =>
  byName(a, b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function disambiguate<T extends { id: string }>(
  items: readonly (T & { base: string })[],
  noun: string,
  reserved: readonly string[] = [],
): (T & { label: string })[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = labelKey(item.base);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const reservedKeys = new Set(reserved.map(labelKey));
  const used = new Set<string>(reservedKeys);
  // Reserve all collision-free literal labels first so numbered fallbacks
  // never collide with another record's own name.
  for (const item of items) {
    const key = labelKey(item.base);
    if (counts.get(key) === 1 && !reservedKeys.has(key)) used.add(key);
  }
  return items.map(item => {
    const key = labelKey(item.base);
    if (counts.get(key) === 1 && !reservedKeys.has(key)) return { ...item, label: item.base };
    let ordinal = 1;
    let label: string;
    do { label = item.base + ' (' + noun + ' ' + ordinal++ + ')'; } while (used.has(labelKey(label)));
    used.add(labelKey(label));
    return { ...item, label };
  });
}

export type LabelChoice = { id: string; label: string };

/** Stable floor labels; duplicate floor names get deterministic ID-ordered suffixes. */
export function floorChoices(
  directory: Pick<Directory, 'floors'>,
  reserved: readonly string[] = [],
): LabelChoice[] {
  const sorted = [...directory.floors].sort(stableByName).map(floor => ({ id: floor.id, base: floor.name }));
  return disambiguate(sorted, 'floor', reserved).map(({ id, label }) => ({ id, label }));
}

export function floorLabels(
  directory: Pick<Directory, 'floors'>,
  reserved: readonly string[] = [],
): Map<string, string> {
  return new Map(floorChoices(directory, reserved).map(choice => [choice.id, choice.label]));
}

/**
 * Stable room labels within each floor, reserving "No room" so a literal room
 * with that name cannot collide with an unassigned room.
 */
export function localRoomLabels(directory: Pick<Directory, 'floors' | 'rooms'>): Map<string, string> {
  const labels = new Map<string, string>();
  const byFloor = new Map<string, { id: string; name: string }[]>();
  for (const room of directory.rooms) {
    const group = byFloor.get(room.floorId) ?? [];
    group.push(room);
    byFloor.set(room.floorId, group);
  }
  for (const rooms of byFloor.values()) {
    const sorted = [...rooms].sort(stableByName).map(room => ({ id: room.id, base: room.name }));
    for (const choice of disambiguate(sorted, 'room', [unassignedRoomLabel])) {
      labels.set(choice.id, choice.label);
    }
  }
  return labels;
}

/**
 * Stable location-aware room choices ("Room · Floor", with deterministic
 * ordinals for same-floor duplicates). Filtering by floor keeps the exact same
 * label as the cross-floor list.
 */
export function roomChoices(
  directory: Pick<Directory, 'floors' | 'rooms'>,
  options: { floorId?: string; reserved?: readonly string[] } = {},
): LabelChoice[] {
  const floorById = new Map(directory.floors.map(floor => [floor.id, floor]));
  const floors = floorLabels(directory);
  const candidates = directory.rooms.flatMap(room => {
    const floor = floorById.get(room.floorId);
    const floorLabel = floors.get(room.floorId);
    return floor && floorLabel
      ? [{ id: room.id, room, floor, base: room.name + ' · ' + floorLabel }]
      : [];
  }).sort((a, b) => stableByName(a.floor, b.floor) || stableByName(a.room, b.room));
  const resolved = disambiguate(candidates, 'room', options.reserved ?? []);
  return resolved
    .filter(item => !options.floorId || item.room.floorId === options.floorId)
    .map(({ id, label }) => ({ id, label }));
}

/** Unique room labels for accessible actions ("Room on Floor", disambiguated). */
export function roomActionLabels(directory: Pick<Directory, 'floors' | 'rooms'>): Map<string, string> {
  const floorById = new Map(directory.floors.map(floor => [floor.id, floor]));
  const floors = floorLabels(directory);
  const localRooms = localRoomLabels(directory);
  const candidates = directory.rooms.flatMap(room => {
    const floor = floorById.get(room.floorId);
    const floorLabel = floors.get(room.floorId);
    const roomLabel = localRooms.get(room.id);
    return floor && floorLabel && roomLabel
      ? [{ id: room.id, room, floor, base: roomLabel + ' on ' + floorLabel }]
      : [];
  }).sort((a, b) => stableByName(a.floor, b.floor) || stableByName(a.room, b.room));
  return new Map(disambiguate(candidates, 'room').map(item => [item.id, item.label]));
}

/** Formats a floor + optional room pair, labeling unassigned rooms explicitly. */
export function locationLabel(
  directory: Pick<Directory, 'floors' | 'rooms'>,
  floorId: string,
  roomId: string | null,
): string {
  const floor = floorLabels(directory).get(floorId) ?? '';
  const room = roomId === null ? unassignedRoomLabel : (localRoomLabels(directory).get(roomId) ?? unassignedRoomLabel);
  return [floor, room].filter(Boolean).join(' · ');
}

export type DeviceLabelInfo = {
  id: string;
  /** Globally unique location-aware label: "Name · Floor · Room" (plus "(device N)" on collisions). */
  label: string;
  /** Disambiguated floor label. */
  floor: string;
  /** Disambiguated room label on that floor, or "No room" when unassigned. */
  room: string;
  /** "Floor · Room" (with "No room" when unassigned). */
  location: string;
  /** Device name, with "(device N)" only when needed to distinguish same-location duplicates. */
  shortName: string;
  duplicate: boolean;
};

/**
 * Stable, globally unique location-aware labels for every device in the
 * directory, independent of record array order.
 */
export function deviceLabels(
  directory: Pick<Directory, 'floors' | 'rooms' | 'points'>,
): Map<string, DeviceLabelInfo> {
  const floors = floorLabels(directory);
  const localRooms = localRoomLabels(directory);
  const candidates = directory.points.map(point => {
    const floor = floors.get(point.floorId) ?? '';
    const room = point.roomId === null ? unassignedRoomLabel : (localRooms.get(point.roomId) ?? unassignedRoomLabel);
    const location = [floor, room].filter(Boolean).join(' · ');
    const base = [point.name, location].filter(Boolean).join(' · ');
    return { id: point.id, point, floor, room, location, base };
  }).sort((a, b) =>
    textOrder.compare(a.point.name, b.point.name) ||
    textOrder.compare(a.floor, b.floor) ||
    textOrder.compare(a.room, b.room) ||
    stableByName(a.point, b.point));

  const resolved = disambiguate(candidates, 'device');
  // Also reserve literal names in each location so a disambiguated shortName
  // cannot collide with a device literally named "Lamp (device 1)".
  const shortUsed = new Map<string, Set<string>>();
  for (const item of resolved) {
    if (item.label !== item.base) continue;
    const locKey = item.point.floorId + '\0' + (item.point.roomId ?? '');
    const set = shortUsed.get(locKey) ?? new Set<string>();
    set.add(labelKey(item.point.name));
    shortUsed.set(locKey, set);
  }
  const fullUsed = new Set(resolved.filter(item => item.label === item.base).map(item => labelKey(item.label)));
  const map = new Map<string, DeviceLabelInfo>();
  for (const item of resolved) {
    const duplicate = item.label !== item.base;
    let label = item.label;
    let shortName = item.point.name;
    if (duplicate) {
      const locKey = item.point.floorId + '\0' + (item.point.roomId ?? '');
      const locSet = shortUsed.get(locKey) ?? new Set<string>();
      shortUsed.set(locKey, locSet);
      let ordinal = 1;
      let suffix: string;
      do {
        suffix = ' (device ' + ordinal++ + ')';
        label = item.base + suffix;
        shortName = item.point.name + suffix;
      } while (fullUsed.has(labelKey(label)) || locSet.has(labelKey(shortName)));
      fullUsed.add(labelKey(label));
      locSet.add(labelKey(shortName));
    }
    map.set(item.id, {
      id: item.id,
      label,
      floor: item.floor,
      room: item.room,
      location: item.location,
      shortName,
      duplicate,
    });
  }
  return map;
}
