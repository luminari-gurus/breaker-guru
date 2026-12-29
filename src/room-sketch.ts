import { byName, textOrder } from './query.js';
import { exactKeys, indexedArrayOnly } from './record-shape.js';
import {
  artboardHeight, artboardWidth, formatLength, fromUnits, roundLength, scaleSnapStep, toUnits, validRoomSize, validScale,
  type RoomSize, type SketchScale,
} from './room-scale.js';

export { artboardHeight, artboardWidth };
/** The smallest rectangle to draw by hand. */
export const minRoomSize = 40;
/** The smallest stored rectangle, so a closet still fits on a floor drawn to scale. */
export const minScaledRoomSize = 10;
export const maxSketchRooms = 100;
export const newSketchRoomLabel = 'New room';

export const roomCorners = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
export type RoomCorner = typeof roomCorners[number];

export type RoomBounds = { x: number; y: number; width: number; height: number };
export type RoomRect = RoomBounds & { roomId: string; size?: RoomSize };
export type RoomSketch = { width: typeof artboardWidth; height: typeof artboardHeight; scale?: SketchScale; rooms: RoomRect[] };

export const blankSketch = (): RoomSketch => ({ width: artboardWidth, height: artboardHeight, rooms: [] });

export function validRoomRect(value: unknown): value is RoomRect {
  const keys = ['roomId', 'x', 'y', 'width', 'height'];
  if (value && Object.hasOwn(value, 'size')) {
    if (!validRoomSize((value as RoomRect).size)) return false;
    keys.push('size');
  }
  if (!exactKeys(value, keys)) return false;
  const { roomId, x, y, width, height } = value as RoomRect;
  return typeof roomId === 'string' && roomId.length > 0 && roomId.length <= 64 &&
    [x, y, width, height].every(Number.isSafeInteger) &&
    x >= 0 && y >= 0 && width >= minScaledRoomSize && height >= minScaledRoomSize &&
    x + width <= artboardWidth && y + height <= artboardHeight;
}

/** A recorded dimension must match its rectangle, so the drawing and the numbers cannot disagree. */
const matchesScale = ({ size, width, height }: RoomRect, scale: SketchScale | undefined) => !size || (scale !== undefined &&
  (size.width === null || toUnits(size.width, scale) === width) &&
  (size.length === null || toUnits(size.length, scale) === height));

export function validateRoomSketch(value: unknown): asserts value is RoomSketch {
  const scaled = Boolean(value) && Object.hasOwn(value as object, 'scale');
  if (!exactKeys(value, ['width', 'height', 'rooms', ...(scaled ? ['scale'] : [])])) throw new Error('Invalid room sketch fields.');
  const { width, height, rooms, scale } = value as RoomSketch;
  if (scaled && !validScale(scale)) throw new Error('Invalid room sketch scale.');
  if (width !== artboardWidth || height !== artboardHeight || !indexedArrayOnly(rooms) ||
      rooms.length > maxSketchRooms || !rooms.every(validRoomRect) ||
      new Set(rooms.map(room => room.roomId)).size !== rooms.length) {
    throw new Error('A room sketch must use the fixed artboard with valid, unique room rectangles inside its bounds.');
  }
  if (!rooms.every(room => matchesScale(room, scale))) throw new Error('Room dimensions must match the sketch scale.');
}

const clamp = (value: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(maximum, value));

/** Half a square of the drawn grid. */
export const snapStep = 25;

/** Moves one edge by a drag distance. While snapping, slight drift along an axis keeps its exact value. */
const dragEdge = (edge: number, delta: number, snap: boolean, step: number) => {
  if (!snap) return edge + Math.round(delta);
  return Math.abs(delta) <= step / 2 ? edge : Math.round(Math.round((edge + delta) / step) * step);
};

export function moveRoom(bounds: RoomBounds, deltaX: number, deltaY: number, snap = false, step = snapStep): RoomBounds {
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return bounds;
  return {
    ...bounds,
    x: clamp(dragEdge(bounds.x, deltaX, snap, step), 0, artboardWidth - bounds.width),
    y: clamp(dragEdge(bounds.y, deltaY, snap, step), 0, artboardHeight - bounds.height),
  };
}

export function resizeRoomCorner(bounds: RoomBounds, corner: RoomCorner, deltaX: number, deltaY: number, snap = false,
  step = snapStep, minimum = minRoomSize): RoomBounds {
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return bounds;
  let left = bounds.x;
  let right = left + bounds.width;
  let top = bounds.y;
  let bottom = top + bounds.height;
  if (corner.endsWith('left')) left = clamp(dragEdge(left, deltaX, snap, step), 0, right - minimum);
  else right = clamp(dragEdge(right, deltaX, snap, step), left + minimum, artboardWidth);
  if (corner.startsWith('top')) top = clamp(dragEdge(top, deltaY, snap, step), 0, bottom - minimum);
  else bottom = clamp(dragEdge(bottom, deltaY, snap, step), top + minimum, artboardHeight);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export const moveScaledRoom = (bounds: RoomBounds, deltaX: number, deltaY: number, snap: boolean, scale: SketchScale) =>
  moveRoom(bounds, deltaX, deltaY, snap, scaleSnapStep(scale));

/** Resizes a room drawn to scale. A side that changes is recorded to the nearest inch or centimetre. */
export function resizeScaledRoom(bounds: RoomBounds, size: RoomSize | null, corner: RoomCorner,
  deltaX: number, deltaY: number, snap: boolean, scale: SketchScale): { bounds: RoomBounds; size: RoomSize | null } {
  const next = resizeRoomCorner(bounds, corner, deltaX, deltaY, snap, scaleSnapStep(scale), minScaledRoomSize);
  // The corner opposite the dragged one stays put while the side settles on its rounded length.
  const settle = (units: number, room: number) => {
    const length = roundLength(fromUnits(units, scale), scale.unit);
    const drawn = toUnits(length, scale);
    return drawn >= minScaledRoomSize && drawn <= room ? { length, drawn } : { length: fromUnits(units, scale), drawn: units };
  };
  let { x, y, width, height } = next;
  let recorded = size ?? { width: null, length: null };
  if (width !== bounds.width) {
    const right = x + width;
    const side = settle(width, corner.endsWith('left') ? right : artboardWidth - x);
    width = side.drawn;
    if (corner.endsWith('left')) x = right - width;
    recorded = { ...recorded, width: side.length };
  }
  if (height !== bounds.height) {
    const bottom = y + height;
    const side = settle(height, corner.startsWith('top') ? bottom : artboardHeight - y);
    height = side.drawn;
    if (corner.startsWith('top')) y = bottom - height;
    recorded = { ...recorded, length: side.length };
  }
  return { bounds: { x, y, width, height },
    size: recorded.width === null && recorded.length === null ? null : recorded };
}

/** One side for display. Sides nobody entered are rounded and marked as estimates. */
const describeSide = (recorded: number | null | undefined, units: number, scale: SketchScale) => recorded != null
  ? formatLength(recorded, scale.unit) : 'about ' + formatLength(roundLength(fromUnits(units, scale), scale.unit), scale.unit);

export const describeRoomSize = (rect: Pick<RoomRect, 'width' | 'height'> & { size?: RoomSize | null }, scale: SketchScale) =>
  describeSide(rect.size?.width, rect.width, scale) + ' × ' + describeSide(rect.size?.length, rect.height, scale);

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
