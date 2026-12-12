import { checkPlanDimensions, inspectPlanHeader, maxPlanFileBytes, maxPlanStoredBytes, validateFloorPlan, type FloorPlan } from './plan-format.js';

export async function normalizePlan(file: Blob): Promise<FloorPlan> {
  if (!file.size || file.size > maxPlanFileBytes) throw new Error('Choose a PNG or JPEG no larger than 8 MiB.');
  return normalize(file, maxPlanFileBytes);
}

export async function normalizeBackupPlan(file: Blob): Promise<FloorPlan> {
  if (!file.size || file.size > maxPlanStoredBytes) throw new Error('Invalid backup image size.');
  return normalize(file, maxPlanStoredBytes);
}

async function normalize(file: Blob, byteLimit: number): Promise<FloorPlan> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const source = inspectPlanHeader(bytes, byteLimit);
  let image: ImageBitmap;
  try {
    image = await createImageBitmap(new Blob([bytes], { type: source.type }), { imageOrientation: 'from-image' });
  } catch {
    throw new Error('Could not decode this floor-plan image. Choose a readable PNG or JPEG.');
  }

  try {
    const { width, height } = image;
    checkPlanDimensions(width, height);
    const same = width === source.width && height === source.height;
    const turned = width === source.height && height === source.width;
    if (!same && !turned) throw new Error('Decoded image dimensions do not match the image header.');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This browser could not process the floor plan.');
    ctx.drawImage(image, 0, 0);
    // The canvas starts with just decoded pixels. No original EXIF, text,
    // camera or location metadata is copied to the stored Blob.
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(result => {
        if (result) resolve(result);
        else reject(new Error('Could not create a normalized floor-plan image.'));
      }, source.type, 0.94);
    });
    const result = { width, height, blob };
    validateFloorPlan(result);
    return result;
  } finally {
    image.close();
  }
}
