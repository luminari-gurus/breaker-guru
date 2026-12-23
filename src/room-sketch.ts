import { byName, textOrder } from './query.js';
import { exactKeys, indexedArrayOnly } from './record-shape.js';

// These are artboard units, not a measurement of a room or floor.
export const artboardWidth = 1000;
export const artboardHeight = 750;
export const minRoomSize = 40;
export const maxSketchRooms = 100;
export const newSketchRoomLabel = 'New room';

export const roomCorners = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
export type RoomCorner = typeof roomCorners[number];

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

const clamp = (value: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(maximum, value));

/** Half a square of the drawn grid. */
export const snapStep = 25;

/** Moves one edge by a drag distance. While snapping, slight drift along an axis keeps its exact value. */
const dragEdge = (edge: number, delta: number, snap: boolean) => {
  if (!snap) return edge + Math.round(delta);
  return Math.abs(delta) <= snapStep / 2 ? edge : Math.round((edge + delta) / snapStep) * snapStep;
};

export function moveRoom(bounds: RoomBounds, deltaX: number, deltaY: number, snap = false): RoomBounds {
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return bounds;
  return {
    ...bounds,
    x: clamp(dragEdge(bounds.x, deltaX, snap), 0, artboardWidth - bounds.width),
    y: clamp(dragEdge(bounds.y, deltaY, snap), 0, artboardHeight - bounds.height),
  };
}

export function resizeRoomCorner(bounds: RoomBounds, corner: RoomCorner, deltaX: number, deltaY: number, snap = false): RoomBounds {
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return bounds;
  let left = bounds.x;
  let right = left + bounds.width;
  let top = bounds.y;
  let bottom = top + bounds.height;
  if (corner.endsWith('left')) left = clamp(dragEdge(left, deltaX, snap), 0, right - minRoomSize);
  else right = clamp(dragEdge(right, deltaX, snap), left + minRoomSize, artboardWidth);
  if (corner.startsWith('top')) top = clamp(dragEdge(top, deltaY, snap), 0, bottom - minRoomSize);
  else bottom = clamp(dragEdge(bottom, deltaY, snap), top + minRoomSize, artboardHeight);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function rectangleStyle(rectangle: RoomBounds) {
  return {
    left: rectangle.x / artboardWidth * 100 + '%', top: rectangle.y / artboardHeight * 100 + '%',
    width: rectangle.width / artboardWidth * 100 + '%', height: rectangle.height / artboardHeight * 100 + '%',
  };
}


// Same-floor room names need not be unique. Use drawing coordinates where
// they distinguish rooms, and ID order for stable labels at the same location.
export function sketchRoomChoices(rooms: readonly { id: string; name: string }[], sketch: RoomSketch) {
  const sorted = [...rooms].sort((a, b) => byName(a, b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const rectangles = new Map(sketch.rooms.map(rect => [rect.roomId, rect]));
  const choices: { id: string; name: string; label: string }[] = [];
  for (let start = 0; start < sorted.length;) {
    const first = sorted[start]!;
    let end = start + 1;
    while (end < sorted.length && textOrder.compare(first.name, sorted[end]!.name) === 0) end++;
    const group = sorted.slice(start, end);
    const positions = group.map(room => {
      const rect = rectangles.get(room.id);
      return rect ? 'left ' + rect.x + ', top ' + rect.y : null;
    });
    const counts = new Map<string, number>();
    for (const location of positions) if (location) counts.set(location, (counts.get(location) ?? 0) + 1);
    for (const [index, room] of group.entries()) {
      const location = positions[index];
      const detail = location ?? 'not drawn yet';
      const ordinal = group.length > 1 && (!location || counts.get(location)! > 1) ? '; room ' + (index + 1) : '';
      const label = group.length > 1 || !location ? room.name + ' (' + detail + ordinal + ')' : room.name;
      choices.push({ id: room.id, name: room.name, label });
    }
    start = end;
  }

  // Browsers collapse whitespace in accessible names. Keep safe literal
  // names first, reserve the creation option, then reserve all remaining
  // collision-free labels before assigning any additional ordinals.
  const normalized = (label: string) => label.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('en');
  const used = new Set([normalized(newSketchRoomLabel)]);
  const conflicts: typeof choices = [];
  const priority = [...choices.filter(room => room.label === room.name), ...choices.filter(room => room.label !== room.name)];
  for (const choice of priority) {
    const key = normalized(choice.label);
    if (used.has(key)) conflicts.push(choice);
    else used.add(key);
  }
  for (const choice of conflicts) {
    const base = choice.label;
    let ordinal = 2;
    do { choice.label = base + ' (choice ' + ordinal++ + ')'; }
    while (used.has(normalized(choice.label)));
    used.add(normalized(choice.label));
  }
  return choices;
}
