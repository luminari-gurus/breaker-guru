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

export function formatPercent(fraction: number, digits: number): string {
  const value = Number((fraction * 100).toFixed(digits));
  return String(Object.is(value, -0) ? 0 : value);
}

export function placementPercentFields(point: Placement | undefined, digits: number): { x: string; y: string } {
  if (!point || !validPlacement(point)) return { x: '', y: '' };
  return { x: formatPercent(point.x, digits), y: formatPercent(point.y, digits) };
}

export type PinHitCandidate<T> = {
  target: T;
  marker: ImageRect;
  hit: ImageRect;
  circular: boolean;
  pressed: boolean;
};

/**
 * Resolves a pointer or hover coordinate across map pins so an invisible 44px
 * hit target never steals activation or hover preview from a neighbor's visible
 * marker. Returns null when the point lies outside every candidate's hit target.
 */
export function resolvePointerPinTarget<T>(
  candidates: readonly PinHitCandidate<T>[],
  clientX: number,
  clientY: number,
): T | null {
  let bestVisible: { target: T; centerDistance: number; pressed: boolean } | null = null;
  let bestHit: { target: T; edgeDistance: number; centerDistance: number } | null = null;
  for (const candidate of candidates) {
    const { marker, hit, circular, pressed } = candidate;
    if (marker.width <= 0 || marker.height <= 0) continue;
    const cx = marker.left + marker.width / 2;
    const cy = marker.top + marker.height / 2;
    const centerDistance = Math.hypot(clientX - cx, clientY - cy);
    let inside: boolean;
    let edgeDistance: number;
    if (circular) {
      const radius = Math.min(marker.width, marker.height) / 2;
      inside = centerDistance <= radius;
      edgeDistance = Math.max(0, centerDistance - radius);
    } else {
      const dx = Math.max(marker.left - clientX, 0, clientX - (marker.left + marker.width));
      const dy = Math.max(marker.top - clientY, 0, clientY - (marker.top + marker.height));
      edgeDistance = Math.hypot(dx, dy);
      inside = edgeDistance === 0;
    }
    if (inside) {
      const nearer = bestVisible && centerDistance < bestVisible.centerDistance - 0.5;
      const tied = bestVisible && Math.abs(centerDistance - bestVisible.centerDistance) <= 0.5;
      if (!bestVisible || nearer || (tied && (pressed || !bestVisible.pressed))) {
        bestVisible = { target: candidate.target, centerDistance, pressed };
      }
      continue;
    }
    if (
      clientX < hit.left || clientX > hit.left + hit.width ||
      clientY < hit.top || clientY > hit.top + hit.height
    ) continue;
    const nearer = bestHit && edgeDistance < bestHit.edgeDistance - 0.5;
    const tied = bestHit && Math.abs(edgeDistance - bestHit.edgeDistance) <= 0.5;
    if (!bestHit || nearer || (tied && centerDistance <= bestHit.centerDistance)) {
      bestHit = { target: candidate.target, edgeDistance, centerDistance };
    }
  }
  return bestVisible?.target ?? bestHit?.target ?? null;
}
