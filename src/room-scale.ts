import { exactKeys } from './record-shape.js';

// Artboard units. A floor's optional scale says how much real width they cover.
export const artboardWidth = 1000;
export const artboardHeight = 750;

export type LengthUnit = 'ft' | 'm';
/** Lengths are whole micrometres, so inches, eighths of an inch and millimetres are all exact. */
export type SketchScale = { unit: LengthUnit; width: number };
/** Recorded dimensions. A null side has not been entered and is only estimated from the drawing. */
export type RoomSize = { width: number | null; length: number | null };

const metre = 1_000_000;
const inch = 25_400;
const foot = 12 * inch;
export const minScaleWidth = metre;
export const maxScaleWidth = 200 * metre;

const isLength = (value: unknown, minimum: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= minimum && (value as number) <= maxScaleWidth;

export function validScale(value: unknown): value is SketchScale {
  if (!exactKeys(value, ['unit', 'width'])) return false;
  const { unit, width } = value as SketchScale;
  return (unit === 'ft' || unit === 'm') && isLength(width, minScaleWidth);
}

export function validRoomSize(value: unknown): value is RoomSize {
  if (!exactKeys(value, ['width', 'length'])) return false;
  const { width, length } = value as RoomSize;
  return [width, length].every(side => side === null || isLength(side, 1)) && (width !== null || length !== null);
}

export const toUnits = (length: number, scale: SketchScale) => Math.round(length * artboardWidth / scale.width);
export const fromUnits = (units: number, scale: SketchScale) => Math.round(units * scale.width / artboardWidth);
export const scaleDepth = (scale: SketchScale) => fromUnits(artboardHeight, scale);

/** The increment a dragged edge settles on: one inch or one centimetre. */
export const roundLength = (length: number, unit: LengthUnit) => {
  const step = unit === 'ft' ? inch : metre / 100;
  return Math.round(length / step) * step;
};

/** The grid a drag snaps to, in artboard units. */
export const scaleSnapStep = (scale: SketchScale) => (scale.unit === 'ft' ? foot : metre / 4) * artboardWidth / scale.width;
export const scaleSnapLabel = (unit: LengthUnit) => unit === 'ft' ? '1 ft' : '0.25 m';

/** The smallest tidy drawing width that shows a corner this far from the top left. */
export function widthToFit(right: number, bottom: number, unit: LengthUnit): number | null {
  const step = unit === 'ft' ? 5 * foot : metre;
  const width = Math.ceil(Math.max(right, bottom * artboardWidth / artboardHeight) / step) * step;
  return width <= maxScaleWidth ? width : null;
}

const decimal = (value: number) => String(Number(value.toFixed(3)));

export function formatLength(length: number, unit: LengthUnit): string {
  if (unit === 'm') return decimal(length / metre) + ' m';
  const inches = Number((length / inch).toFixed(3));
  const feet = Math.floor(inches / 12);
  const rest = decimal(inches - feet * 12);
  if (rest === '0') return feet + ' ft';
  return (feet ? feet + ' ft ' : '') + rest + ' in';
}

const number = String.raw`\d+(?:\.\d+)?`;
const fraction = String.raw`(?:\d+\s+)?\d+/\d+`;
const metric = new RegExp(`^(${number})\\s*(m|cm|mm)$`);
const imperial = new RegExp(`^(?:(${number})\\s*(?:feet|foot|ft|'))?\\s*(?:(${fraction}|${number})\\s*(inches|inch|in|")?)?$`);

const inchesOf = (text: string) => text.split(/\s+/).reduce((sum, part) => {
  const [top, bottom] = part.split('/').map(Number);
  return sum + (bottom === undefined ? top! : top! / bottom);
}, 0);

/** Reads entries such as 12 ft 6 in, 12' 6 1/2", 12.5 or 3.8 m. A bare number uses the floor's unit. */
export function parseLength(text: string, unit: LengthUnit): number | null {
  const value = text.normalize('NFKC').trim().toLowerCase()
    .replace(/[\u2018\u2019\u2032]/gu, "'").replace(/[\u201c\u201d\u2033]|''/gu, '"').replace(/(\d),(\d)/gu, '$1.$2');
  const finish = (length: number) => {
    const rounded = Math.round(length);
    return isLength(rounded, 0) ? rounded : null;
  };
  if (new RegExp(`^${number}$`).test(value)) return finish(Number(value) * (unit === 'ft' ? foot : metre));
  const measured = metric.exec(value);
  if (measured) return finish(Number(measured[1]) * { m: metre, cm: metre / 100, mm: metre / 1000 }[measured[2] as 'm' | 'cm' | 'mm']);
  const [, feet, inches, mark] = imperial.exec(value) ?? [];
  // Without a foot mark, inches must say so; with one, they are what remains of a foot.
  if (feet === undefined ? !inches || !mark : inches !== undefined && inchesOf(inches) >= 12) return null;
  return finish(Number(feet ?? 0) * foot + (inches ? inchesOf(inches) : 0) * inch);
}
