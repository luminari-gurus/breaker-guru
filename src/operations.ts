import { validate, type Directory } from './model.js';
import { byName } from './query.js';

export function previewBulk(directory: Directory, ids: readonly string[]) {
  const selected = new Set(ids);
  const points = directory.points.filter(point => selected.has(point.id)).sort(byName);
  if (!points.length || points.length !== ids.length) {
    throw new Error('Select existing devices once each.');
  }
  return { points, conflicts: points.filter(point => point.assignment !== null) };
}

export function bulkAssign(directory: Directory, ids: readonly string[], breakerId: string): Directory {
  const { conflicts } = previewBulk(directory, ids);
  if (!directory.breakers.some(breaker => breaker.id === breakerId)) throw new Error('Choose an existing breaker.');
  if (conflicts.length) throw new Error('Deselect already assigned devices.');
  const selected = new Set(ids);
  const next: Directory = {
    ...directory,
    revision: crypto.randomUUID(),
    points: directory.points.map(point => selected.has(point.id)
      ? { ...point, assignment: { breakerId, confidence: 'inferred', evidence: null } }
      : point),
  };
  validate(next);
  return next;
}

export function previewDeleteBreaker(directory: Directory, breakerId: string) {
  const breaker = directory.breakers.find(record => record.id === breakerId);
  if (!breaker) throw new Error('Breaker not found.');
  const points = directory.points.filter(point => point.assignment?.breakerId === breakerId).sort(byName);
  return { breaker, points };
}

export function deleteBreaker(directory: Directory, breakerId: string): Directory {
  const { points } = previewDeleteBreaker(directory, breakerId);
  const affected = new Set(points.map(point => point.id));
  const next: Directory = {
    ...directory,
    revision: crypto.randomUUID(),
    breakers: directory.breakers.filter(breaker => breaker.id !== breakerId),
    points: directory.points.map(point => affected.has(point.id) ? { ...point, assignment: null } : point),
  };
  validate(next);
  return next;
}
