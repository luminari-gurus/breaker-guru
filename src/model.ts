export const floor = { id: 'ground', name: 'Ground floor' };
export const panel = { id: 'main', name: 'Main panel' };

type Breaker = {
  id: string;
  panelId: string;
  name: string;
  position: string;
  amps: number | null;
};

type Outlet = {
  id: string;
  floorId: string;
  name: string;
  breakerId: string | null;
};

export type Directory = {
  revision: string | null;
  breakers: Breaker[];
  outlets: Outlet[];
};

export const emptyDirectory = (): Directory => ({ revision: null, breakers: [], outlets: [] });

function validText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length > 0 &&
    value.length <= limit && value === value.trim();
}

// Validate reads as well as edits: never silently replace an unreadable directory.
export function validate(data: unknown): asserts data is Directory {
  if (!data || typeof data !== 'object' ||
      !('revision' in data) || !(data.revision === null || validText(data.revision, 64)) ||
      !('breakers' in data) || !Array.isArray(data.breakers) ||
      !('outlets' in data) || !Array.isArray(data.outlets)) {
    throw new Error('Invalid directory.');
  }

  const ids = new Set<string>();
  const positions = new Set<string>();
  for (const record of [...data.breakers, ...data.outlets]) {
    if (!record || !validText(record.id, 64) || ids.has(record.id)) {
      throw new Error('Invalid or duplicate ID.');
    }
    if (!validText(record.name, 80)) throw new Error('Enter a name.');
    ids.add(record.id);
  }
  const breakerIds = new Set<string>();
  for (const breaker of data.breakers) {
    if (breaker.panelId !== panel.id) throw new Error('Unknown panel.');
    if (!validText(breaker.position, 20)) throw new Error('Enter a panel position.');
    const key = breaker.position.toLowerCase();
    if (positions.has(key)) throw new Error('That position is already in use.');
    positions.add(key);
    breakerIds.add(breaker.id);
    if (breaker.amps !== null && (!Number.isFinite(breaker.amps) || breaker.amps <= 0)) {
      throw new Error('Enter a positive rating or leave it blank.');
    }
  }
  for (const outlet of data.outlets) {
    if (outlet.floorId !== floor.id) throw new Error('Unknown floor.');
    if (outlet.breakerId !== null && !breakerIds.has(outlet.breakerId)) {
      throw new Error('Unknown breaker.');
    }
  }
}

export type Edit =
  | { kind: 'breaker'; id?: string; name: string; position: string; amps: number | null }
  | { kind: 'outlet'; id?: string; name: string; breakerId: string | null };

export function applyEdit(directory: Directory, edit: Edit): Directory {
  const id = edit.id ?? crypto.randomUUID();
  const name = edit.name.trim();
  const next = { ...directory, revision: crypto.randomUUID() };

  if (edit.kind === 'breaker') {
    const record = { id, name, panelId: panel.id, position: edit.position.trim(), amps: edit.amps };
    next.breakers = replace(directory.breakers, edit.id, record);
  } else {
    const record = { id, name, floorId: floor.id, breakerId: edit.breakerId };
    next.outlets = replace(directory.outlets, edit.id, record);
  }
  validate(next);
  return next;
}

function replace<T extends { id: string }>(rows: T[], id: string | undefined, record: T): T[] {
  if (id === undefined) return [...rows, record];
  if (!rows.some(row => row.id === id)) throw new Error('Record not found.');
  return rows.map(row => row.id === id ? record : row);
}
