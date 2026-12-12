import { validate, type Directory, type Point, type SwitchDetails } from './model.js';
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
