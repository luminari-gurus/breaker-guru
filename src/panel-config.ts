import { floorSurface, validate, type Directory } from './model.js';
import { maxConfiguredSlots, maxLayoutPosition, panelRoom, validPanelSettings, type PanelSettings } from './panel-positions.js';
import { validPlacement, type Placement } from './placement.js';
import { byName } from './query.js';

type PanelSettingsEdit = Omit<PanelSettings, 'placement'>;

/** A pin placed for one room says nothing about another, so changing the room clears it. */
export function previewPanelSettings(directory: Directory, settings: PanelSettingsEdit): Directory {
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
  const placement = previous?.roomId === roomId ? previous.placement : undefined;
  const next = { ...workspace,
    ...(roomId === null && slotCount === null ? {}
      : { panelSettings: { roomId, slotCount, ...(placement ? { placement } : {}) } }) };
  validate(next);
  return next;
}

export const applyPanelSettings = (directory: Directory, settings: PanelSettingsEdit) =>
  ({ ...previewPanelSettings(directory, settings), revision: crypto.randomUUID() });

/** Places or moves the panel pin on its assigned room's floor, or clears it with null. */
export function setPanelPlacement(directory: Directory, placement: Placement | null): Directory {
  const settings = directory.panelSettings;
  const room = panelRoom(directory);
  if (!settings || !room) throw new Error('Assign the main panel to a room before placing it on the map.');
  if (!validPanelSettings(settings)) throw new Error('This version cannot safely edit the stored panel settings.');
  if (placement ? !validPlacement(placement) || !floorSurface(directory.floors.find(floor => floor.id === room.floorId))
    : !settings.placement) {
    throw new Error(placement ? 'Choose a valid panel location on a floor that has a plan.' : 'The main panel is not on the map.');
  }
  const { placement: _previous, ...kept } = settings;
  const next = { ...directory, revision: crypto.randomUUID(),
    panelSettings: { ...kept, ...(placement ? { placement: { x: placement.x, y: placement.y } } : {}) } };
  validate(next);
  return next;
}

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
