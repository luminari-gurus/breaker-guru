import { exactKeys, indexedArrayOnly } from './record-shape.js';

// These are artboard units, not a measurement of a room or floor.
export const artboardWidth = 1000;
export const artboardHeight = 750;
export const minRoomSize = 40;
export const maxSketchRooms = 100;

export type RoomBounds = { x: number; y: number; width: number; height: number };
export type RoomRect = RoomBounds & { roomId: string };
export type RoomSketch = { width: typeof artboardWidth; height: typeof artboardHeight; rooms: RoomRect[] };

export const blankSketch = (): RoomSketch => ({ width: artboardWidth, height: artboardHeight, rooms: [] });

export function validRoomRect(value: unknown): value is RoomRect {
  if (!exactKeys(value, ['roomId', 'x', 'y', 'width', 'height'])) return false;
  const { roomId, x, y, width, height } = value as RoomRect;
  return typeof roomId === 'string' && roomId.length > 0 && roomId.length <= 64 &&
    [x, y, width, height].every(Number.isSafeInteger) &&
    x >= 0 && y >= 0 && width >= minRoomSize && height >= minRoomSize &&
    x + width <= artboardWidth && y + height <= artboardHeight;
}

export function validateRoomSketch(value: unknown): asserts value is RoomSketch {
  if (!exactKeys(value, ['width', 'height', 'rooms'])) throw new Error('Invalid room sketch fields.');
  const { width, height, rooms } = value as RoomSketch;
  if (width !== artboardWidth || height !== artboardHeight || !indexedArrayOnly(rooms) ||
      rooms.length > maxSketchRooms || !rooms.every(validRoomRect) ||
      new Set(rooms.map(room => room.roomId)).size !== rooms.length) {
    throw new Error('A room sketch must use the fixed artboard with valid, unique room rectangles inside its bounds.');
  }
}

export function rectangleStyle(rectangle: RoomBounds) {
  return {
    left: rectangle.x / artboardWidth * 100 + '%', top: rectangle.y / artboardHeight * 100 + '%',
    width: rectangle.width / artboardWidth * 100 + '%', height: rectangle.height / artboardHeight * 100 + '%',
  };
}
