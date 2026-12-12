export const maxPlanFileBytes = 8 * 1024 * 1024;
export const maxPlanStoredBytes = 16 * 1024 * 1024;
const maxSide = 4096;
const maxPixels = 8_000_000;

export type PlanMime = 'image/png' | 'image/jpeg';
export type PlanDimensions = { type: PlanMime; width: number; height: number };
export type FloorPlan = { blob: Blob; width: number; height: number };

export function checkPlanDimensions(width: number, height: number) {
  if (![width, height].every(size => Number.isSafeInteger(size) && size > 0 &&
      size <= maxSide) || width * height > maxPixels) {
    throw new Error('Floor plans must be at most 4,096 pixels per side and 8 megapixels total.');
  }
}

const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
const frameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

export function inspectPlanHeader(bytes: Uint8Array, byteLimit = maxPlanFileBytes): PlanDimensions {
  if (bytes.byteLength > byteLimit) throw new Error('Choose a PNG or JPEG no larger than 8 MiB.');
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (pngSignature.every((byte, index) => bytes[index] === byte)) {
    if (bytes.length < 33 || data.getUint32(8) !== 13 || data.getUint32(12) !== 0x49484452) {
      throw new Error('The PNG header is invalid.');
    }
    const width = data.getUint32(16);
    const height = data.getUint32(20);
    checkPlanDimensions(width, height);
    return { type: 'image/png', width, height };
  }

  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    // Read the frame header before invoking a decoder, avoiding large
    // allocations from hostile or accidentally oversized image dimensions.
    let i = 2;
    while (i < bytes.length && bytes[i] === 0xff) {
      while (bytes[i] === 0xff) i++;
      const marker = bytes[i++];
      if (marker === undefined || marker === 0x00 || marker === 0xda || marker === 0xd9) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (i + 2 > bytes.length) break;
      const size = data.getUint16(i);
      if (size < 2 || i + size > bytes.length) break;
      if (frameMarkers.has(marker)) {
        if (size < 8) break;
        const width = data.getUint16(i + 5);
        const height = data.getUint16(i + 3);
        checkPlanDimensions(width, height);
        return { type: 'image/jpeg', width, height };
      }
      i += size;
    }
    throw new Error('The JPEG header is invalid.');
  }

  throw new Error('Choose a PNG or JPEG image. SVG and PDF are not supported.');
}

export function validateFloorPlan(plan: unknown): asserts plan is FloorPlan {
  if (!plan || typeof plan !== 'object') throw new Error('Invalid floor-plan record.');
  const { blob, width, height } = plan as FloorPlan;
  if (!(blob instanceof Blob) || !['image/png', 'image/jpeg'].includes(blob.type) ||
      blob.size === 0 || blob.size > maxPlanStoredBytes) throw new Error('Invalid floor-plan image.');
  checkPlanDimensions(width, height);
}
