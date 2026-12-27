import { roomChoices } from './labels.js';
import { validate, type Directory } from './model.js';
import { maxConfiguredSlots, maxLayoutPosition, validPanelSettings, type PanelSettings } from './panel-positions.js';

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
  return roomChoices(directory, { reserved: [unassignedPanelRoom] });
}
