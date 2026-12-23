import { canBeControlled, validate, type Directory, type Point, type SwitchDetails } from './model.js';
import { byName } from './query.js';

export function controlLinks(directory: Directory, id: string) {
  const point = directory.points.find(item => item.id === id);
  const targets = new Set(point?.switchDetails?.targets);
  return {
    controls: directory.points.filter(item => targets.has(item.id)).sort(byName),
    controlledBy: directory.points.filter(item => item.switchDetails?.targets.includes(id)).sort(byName),
  };
}

function requireSwitch(directory: Directory, id: string): Point {
  const point = directory.points.find(item => item.id === id);
  if (point?.kind !== 'Switch') throw new Error('Choose an existing switch.');
  return point;
}

/** Eligible targets by location: the switch's own room, then its floor, then the rest by name. */
export function targetGroups(directory: Directory, id: string) {
  const origin = requireSwitch(directory, id);
  const eligible = directory.points.filter(item => canBeControlled(item.kind)).sort(byName);
  const floors = [...directory.floors].sort(byName);
  const groups = floors.flatMap(floor => {
    const rooms = directory.rooms.filter(room => room.floorId === floor.id).sort(byName);
    return [...rooms, null].map(room => ({
      name: floor.name + ' · ' + (room?.name ?? 'No room'),
      rank: floor.id !== origin.floorId ? 2 : (room?.id ?? null) !== origin.roomId ? 1 : 0,
      points: eligible.filter(item => item.floorId === floor.id && item.roomId === (room?.id ?? null)),
    }));
  });
  return groups.filter(group => group.points.length).sort((a, b) => a.rank - b.rank)
    .map(({ name, points }) => ({ name, points }));
}

export function setSwitchControls(directory: Directory, id: string, details: SwitchDetails): Directory {
  const point = requireSwitch(directory, id);
  const { switchDetails: _old, ...base } = point;
  const nextPoint: Point = details.role === null && details.style === null && details.targets.length === 0
    ? base : { ...base, switchDetails: { role: details.role, style: details.style, targets: [...details.targets] } };
  const next: Directory = {
    ...directory, revision: crypto.randomUUID(),
    points: directory.points.map(item => item.id === id ? nextPoint : item),
  };
  validate(next);
  return next;
}

export function previewDeleteSwitch(directory: Directory, id: string) {
  return { point: requireSwitch(directory, id), controls: controlLinks(directory, id).controls };
}

export function deleteSwitch(directory: Directory, id: string): Directory {
  requireSwitch(directory, id);
  // A switch can be a source, never a target. Removing that source removes
  // only its own outgoing links, not its controlled records or other sources.
  const next = { ...directory, revision: crypto.randomUUID(),
    points: directory.points.filter(point => point.id !== id) };
  validate(next);
  return next;
}
