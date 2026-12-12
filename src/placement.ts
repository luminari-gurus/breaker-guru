export type Placement = { x: number; y: number };

export function validPlacement(value: unknown): value is Placement {
  if (!value || typeof value !== 'object') return false;
  const { x, y } = value as Placement;
  return [x, y].every(part => Number.isFinite(part) && part >= 0 && part <= 1);
}

export type ImageRect = { left: number; top: number; width: number; height: number };

export function pointOnImage(clientX: number, clientY: number, rect: ImageRect): Placement | null {
  if (![rect.left, rect.top, rect.width, rect.height].every(Number.isFinite) ||
      rect.width <= 0 || rect.height <= 0) return null;
  const position = { x: (clientX - rect.left) / rect.width, y: (clientY - rect.top) / rect.height };
  return validPlacement(position) ? position : null;
}

export function percentPosition(horizontal: number, vertical: number): Placement | null {
  const position = { x: horizontal / 100, y: vertical / 100 };
  return validPlacement(position) ? position : null;
}
