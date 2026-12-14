import { validate, type Directory } from './model.js';
import { maxConfiguredSlots, maxLayoutPosition, validPanelSettings, type PanelSettings } from './panel-positions.js';
import { byName } from './query.js';

export function previewPanelSettings(directory: Directory, settings: PanelSettings): Directory {
  if (!validPanelSettings(settings)) throw new Error('Enter a whole number from 1 to ' + maxConfiguredSlots + ', or leave the count blank.');
  const { roomId, slotCount } = settings;
  if (roomId !== null && !directory.rooms.some(room => room.id === roomId)) throw new Error('Choose an existing room or leave the panel unassigned.');

  const limit = slotCount ?? maxLayoutPosition;
  const blocked = [...(directory.recordedEmptySlots ?? []),
    ...directory.breakers.flatMap(breaker => breaker.physicalSlots ?? [])].filter(slot => slot > limit).sort((a, b) => a - b);
  if (blocked.length) {
    throw new Error('Cannot use ' + limit + ' slots. Move or clear recorded breaker positions and empty marks above that size first (slots ' +
      blocked.join(', ') + ').');
  }

  const { panelSettings: previous, ...workspace } = directory;
  // Also protect direct preview calls: unknown persisted settings cannot
  // be flattened by a similarly shaped settings edit.
  if (Object.hasOwn(directory, 'panelSettings') && !validPanelSettings(previous)) {
    throw new Error('This version cannot safely edit the stored panel settings.');
  }
  const next = { ...workspace,
    ...(roomId === null && slotCount === null ? {} : { panelSettings: { roomId, slotCount } }) };
  validate(next);
  return next;
}

export const applyPanelSettings = (directory: Directory, settings: PanelSettings) =>
  ({ ...previewPanelSettings(directory, settings), revision: crypto.randomUUID() });

export const unassignedPanelRoom = 'No room assigned';

export function panelRoomChoices(directory: Pick<Directory, 'rooms' | 'floors'>) {
  const floors = new Map(directory.floors.map(floor => [floor.id, floor]));
  const sort = (a: { id: string; name: string }, b: { id: string; name: string }) =>
    byName(a, b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const candidates = directory.rooms.flatMap(room => {
    const floor = floors.get(room.floorId);
    return floor ? [{ room, floor, label: room.name + ' · ' + floor.name }] : [];
  }).sort((a, b) => sort(a.floor, b.floor) || sort(a.room, b.room));
  const key = (label: string) => label.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLocaleLowerCase('en');
  const counts = new Map<string, number>();
  for (const { label } of candidates) counts.set(key(label), (counts.get(key(label)) ?? 0) + 1);
  const used = new Set([key(unassignedPanelRoom), ...counts.keys()]);
  return candidates.map(({ room, label }) => {
    const base = label;
    if (counts.get(key(base))! > 1) {
      let ordinal = 1;
      do { label = base + ' (room ' + ordinal++ + ')'; } while (used.has(key(label)));
      used.add(key(label));
    }
    return { id: room.id, label };
  });
}
