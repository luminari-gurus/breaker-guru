import { validate, type Directory, type Floor } from './model.js';
import { panelRoom, validPanelSettings } from './panel-positions.js';
import { exactKeys, indexedArrayOnly } from './record-shape.js';
import { artboardHeight, artboardWidth, toUnits, validScale, type SketchScale } from './room-scale.js';
import { minScaledRoomSize, validateRoomSketch, type RoomRect, type RoomSketch } from './room-sketch.js';

export function sketchFloor(directory: Directory, floorId: string): Floor & { sketch: RoomSketch } {
  const floor = directory.floors.find(item => item.id === floorId);
  if (!floor?.sketch || floor.plan) throw new Error('Choose a floor with a room sketch.');
  // A successful rewrite may not discard non-index or unknown sketch fields
  // that can survive structured cloning into IndexedDB.
  validateRoomSketch(floor.sketch);
  if (!indexedArrayOnly(directory.floors)) throw new Error('This workspace contains floor data this version cannot safely edit.');
  return { ...floor, sketch: floor.sketch };
}

const withSketch = (directory: Directory, floorId: string, sketch: RoomSketch): Directory => ({
  ...directory, floors: directory.floors.map(floor => floor.id === floorId ? { ...floor, sketch } : floor),
});

/** The real width that makes the drawn rooms span this far, or the whole drawing area if there are none. */
export function scaleWidthFor(sketch: RoomSketch, width: number): number {
  if (!sketch.rooms.length) return width;
  const left = Math.min(...sketch.rooms.map(room => room.x));
  const right = Math.max(...sketch.rooms.map(room => room.x + room.width));
  return Math.round(width * artboardWidth / (right - left));
}

/** Redraws a scaled floor at another width. Rooms and pins move together and keep their real sizes and layout. */
export function zoomSketch(directory: Directory, floorId: string, width: number): Directory {
  const { sketch } = sketchFloor(directory, floorId);
  if (!sketch.scale) throw new Error('Set a floor scale first.');
  const scale: SketchScale = { ...sketch.scale, width };
  if (!validScale(scale)) throw new Error('Enter a floor width from 1 m to 200 m (about 3 ft to 656 ft).');
  const factor = sketch.scale.width / width;
  if (factor === 1) return directory;
  const names = new Map(directory.rooms.map(room => [room.id, room.name]));
  const rooms = sketch.rooms.map((rect): RoomRect => {
    // Rounding shared edges, not sizes, keeps neighbouring estimated rooms touching.
    const side = (start: number, units: number, recorded: number | null | undefined, room: number) => {
      const from = Math.round(start * factor);
      const drawn = recorded != null ? toUnits(recorded, scale) : Math.round((start + units) * factor) - from;
      if (drawn < minScaledRoomSize) throw new Error(names.get(rect.roomId) + ' would be too small to draw at this scale.');
      // Allow only for the rounding of an edge that sits on the border.
      if (drawn > room || from + drawn > room + 1) throw new Error(names.get(rect.roomId) + ' would not fit in the drawing area at this scale.');
      return { from: Math.min(from, room - drawn), drawn };
    };
    const across = side(rect.x, rect.width, rect.size?.width, artboardWidth);
    const down = side(rect.y, rect.height, rect.size?.length, artboardHeight);
    return { ...rect, x: across.from, y: down.from, width: across.drawn, height: down.drawn };
  });
  const placed = directory.points.filter(point => point.floorId === floorId && point.placement);
  if (placed.length && (!indexedArrayOnly(directory.points) || placed.some(point => !exactKeys(point.placement, ['x', 'y'])))) {
    throw new Error('This workspace contains pin data this version cannot safely edit. Open a version that supports it.');
  }
  const outside = placed.find(point => point.placement!.x * factor > 1 || point.placement!.y * factor > 1);
  if (outside) throw new Error('The pin for ' + outside.name + ' would fall outside the drawing area at this scale.');
  const settings = panelRoom(directory)?.floorId === floorId ? directory.panelSettings : undefined;
  const panelPin = settings?.placement;
  if (panelPin && !validPanelSettings(settings)) {
    throw new Error('This version cannot safely edit the stored panel settings.');
  }
  if (panelPin && (panelPin.x * factor > 1 || panelPin.y * factor > 1)) {
    throw new Error('The main panel pin would fall outside the drawing area at this scale.');
  }
  return {
    ...withSketch(directory, floorId, { ...sketch, scale, rooms }),
    points: placed.length ? directory.points.map(point => point.floorId === floorId && point.placement
      ? { ...point, placement: { x: point.placement.x * factor, y: point.placement.y * factor } } : point) : directory.points,
    ...(settings && panelPin
      ? { panelSettings: { ...settings, placement: { x: panelPin.x * factor, y: panelPin.y * factor } } } : {}),
  };
}

/** Adding or removing a scale never moves anything. Changing one zooms the floor. */
export function setSketchScale(directory: Directory, floorId: string, scale: SketchScale | null): Directory {
  const { sketch } = sketchFloor(directory, floorId);
  let next: Directory;
  if (!scale) {
    const { scale: _scale, ...unscaled } = sketch;
    next = withSketch(directory, floorId, { ...unscaled, rooms: sketch.rooms.map(({ size: _size, ...rect }) => rect) });
  } else {
    if (!validScale(scale)) throw new Error('Enter a floor width from 1 m to 200 m (about 3 ft to 656 ft).');
    const zoomed = sketch.scale ? zoomSketch(directory, floorId, scale.width) : directory;
    next = withSketch(zoomed, floorId, { ...sketchFloor(zoomed, floorId).sketch, scale });
  }
  next = { ...next, revision: crypto.randomUUID() };
  validate(next);
  return next;
}
