import { stableByName } from './labels.js';
import { floorLevel, maxFloorLevel, type Directory, type Floor } from './model.js';
import { artboardHeight, artboardWidth, type RoomBounds } from './room-sketch.js';

/** Floors from the top of the house down. Floors sharing a level fall back to name order. */
export const floorsFromTop = (floors: readonly Floor[]) =>
  [...floors].sort((a, b) => floorLevel(b) - floorLevel(a) || stableByName(a, b));

/** The floor to open on: the one nearest ground level, preferring above ground to below. */
export const startingFloor = (floors: readonly Floor[]): Floor | undefined =>
  [...floors].sort((a, b) => Math.abs(floorLevel(a)) - Math.abs(floorLevel(b)) ||
    floorLevel(b) - floorLevel(a) || stableByName(a, b))[0];

/** The level offered for a new floor: directly above the current top floor. */
export const nextLevel = (floors: readonly Floor[]) =>
  Math.min(maxFloorLevel, Math.max(...floors.map(floorLevel)) + 1);

const slabDepth = 70;
const margin = 12;
const cos30 = Math.sqrt(3) / 2;

/** Projects an artboard position onto the slab. Units are the artboard's, not a measurement. */
const project = (x: number, y: number) => [(x - y + artboardHeight) * cos30, (x + y) / 2] as const;

const pointList = (corners: readonly (readonly [number, number])[]) =>
  corners.map(corner => corner.map(value => value.toFixed(1)).join(',')).join(' ');

/** Isometric corners of a rectangle drawn on the artboard, clockwise from its top left. */
export function isometricRectangle({ x, y, width, height }: RoomBounds): string {
  return pointList([project(x, y), project(x + width, y), project(x + width, y + height), project(x, y + height)]);
}

function shape(name: string, attributes: Record<string, string>) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

/** One floor as an isometric slab, with its sketched rooms when it has any. */
function slab(floor: Floor) {
  const across = (artboardWidth + artboardHeight) * cos30;
  const down = (artboardWidth + artboardHeight) / 2 + slabDepth;
  const svg = shape('svg', {
    viewBox: [-margin, -margin, across + 2 * margin, down + 2 * margin].map(value => value.toFixed(1)).join(' '),
    class: 'house-slab', 'aria-hidden': 'true', focusable: 'false',
  });
  const [left, front, right] = [project(0, artboardHeight), project(artboardWidth, artboardHeight), project(artboardWidth, 0)];
  const side = (a: readonly [number, number], b: readonly [number, number]) =>
    pointList([a, b, [b[0], b[1] + slabDepth], [a[0], a[1] + slabDepth]]);
  svg.append(
    shape('polygon', { points: side(left, front), class: 'slab-left' }),
    shape('polygon', { points: side(front, right), class: 'slab-right' }),
    shape('polygon', {
      points: isometricRectangle({ x: 0, y: 0, width: artboardWidth, height: artboardHeight }), class: 'slab-top',
    }),
    ...(floor.sketch?.rooms ?? []).map(room => shape('polygon', { points: isometricRectangle(room), class: 'slab-room' })),
  );
  return svg;
}

const count = (total: number, noun: string) => total + ' ' + noun + (total === 1 ? '' : 's');

/** Stacks every floor in level order. Each floor is one button, so its drawing and label share a target. */
export function renderHouse(
  container: HTMLElement, directory: Directory, labels: ReadonlyMap<string, string>,
  currentId: string, choose: (floorId: string) => void,
) {
  const floors = floorsFromTop(directory.floors);
  container.replaceChildren(...floors.map((floor, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'house-floor';
    button.dataset.floor = floor.id;
    button.setAttribute('aria-pressed', String(floor.id === currentId));
    button.onclick = () => choose(floor.id);
    const label = document.createElement('span');
    label.className = 'house-label';
    const name = document.createElement('strong');
    name.textContent = labels.get(floor.id) ?? floor.name;
    const level = document.createElement('span');
    level.textContent = 'Level ' + floorLevel(floor);
    const contents = document.createElement('span');
    contents.textContent = count(directory.rooms.filter(room => room.floorId === floor.id).length, 'room') + ' · ' +
      count(directory.points.filter(point => point.floorId === floor.id).length, 'device');
    label.append(name, level, contents);
    const drawing = slab(floor);
    // Upper slabs sit in front of lower ones. Only the drawings are layered, so an
    // upper button's empty space never covers the exposed edge of the slab below.
    drawing.style.zIndex = String(floors.length - index);
    button.append(drawing, label);
    const item = document.createElement('li');
    item.append(button);
    return item;
  }));
}
