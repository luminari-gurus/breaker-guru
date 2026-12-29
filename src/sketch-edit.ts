import { validate, type Directory } from './model.js';
import { indexedArrayOnly } from './record-shape.js';
import { type RoomSize } from './room-scale.js';
import { validRoomRect, type RoomBounds, type RoomRect } from './room-sketch.js';
import { sketchFloor, zoomSketch } from './sketch-scale.js';

export type SketchRoomEdit =
  | { kind: 'draw'; roomId: string; create: boolean; name: string; bounds: RoomBounds;
      size?: RoomSize | null;
      /** Redraw the whole floor at this real width first. The bounds are positions on the redrawn floor. */
      zoomTo?: number }
  | { kind: 'remove'; roomId: string };

export function editSketchRoom(directory: Directory, floorId: string, edit: SketchRoomEdit): Directory {
  sketchFloor(directory, floorId);
  if (edit.kind === 'draw' && edit.zoomTo !== undefined) directory = zoomSketch(directory, floorId, edit.zoomTo);
  const { sketch } = sketchFloor(directory, floorId);

  const directoryRoom = directory.rooms.find(room => room.id === edit.roomId);
  const existingRoom = directoryRoom?.floorId === floorId ? directoryRoom : undefined;
  const existingRect = sketch.rooms.find(rectangle => rectangle.roomId === edit.roomId);
  let rooms = directory.rooms;
  let rectangles: RoomRect[];
  if (edit.kind === 'remove') {
    if (!existingRoom || !existingRect) throw new Error('Choose a rectangle on this sketch.');
    rectangles = sketch.rooms.filter(rectangle => rectangle.roomId !== edit.roomId);
  } else {
    const { x, y, width, height } = edit.bounds;
    const rectangle = { roomId: edit.roomId, x, y, width, height, ...(edit.size ? { size: edit.size } : {}) };
    const name = edit.name.trim();
    if (!name || name.length > 80) throw new Error('Enter a room name, up to 80 characters.');
    if (!validRoomRect(rectangle)) throw new Error('Enter whole-number dimensions inside the artboard.');
    if (edit.create ? directoryRoom !== undefined : !existingRoom) throw new Error('Choose an existing room on this floor or add a new one.');
    if (edit.create || existingRoom?.name !== name) {
      if (!indexedArrayOnly(rooms)) throw new Error('This workspace contains room data this version cannot safely edit.');
      rooms = edit.create ? [...rooms, { id: edit.roomId, floorId, name }]
        : rooms.map(room => room.id === edit.roomId ? { ...room, name } : room);
    }
    rectangles = existingRect ? sketch.rooms.map(rect => rect.roomId === edit.roomId ? rectangle : rect)
      : [...sketch.rooms, rectangle];
  }

  const next = {
    ...directory,
    revision: crypto.randomUUID(),
    rooms,
    floors: directory.floors.map(item => item.id === floorId ? { ...item, sketch: { ...sketch, rooms: rectangles } } : item),
  };
  validate(next);
  return next;
}
