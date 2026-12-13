import { mainPanel, type Breaker, type Directory } from './model.js';
import { byName, textOrder } from './query.js';

// A display convention, not an assertion about the real panel's capacity.
export const maxLayoutPosition = 42;
const maxShownBlankRows = 3;

type Entry = { breaker: Breaker; label: string };
type Reason = 'nonstandard' | 'outside' | 'conflict';
type Fallback = Entry & { reason: Reason };
export type PanelSlot =
  | { position: number; kind: 'recorded'; entry: Entry }
  | { position: number; kind: 'blank' | 'conflict' };
export type PanelRow =
  | { kind: 'pair'; odd: PanelSlot; even: PanelSlot }
  | { kind: 'gap'; from: number; through: number };

export function panelLayout(directory: Directory): { rows: PanelRow[]; fallback: Fallback[] } {
  const entries = new Map<number, Entry[]>();
  const fallback: Fallback[] = [];
  for (const breaker of directory.breakers) {
    if (breaker.panelId !== mainPanel.id) continue;
    for (const label of breaker.positions) {
      const entry = { breaker, label };
      const position = /^[0-9]+$/.test(label) ? Number(label) : 0;
      if (position < 1) fallback.push({ ...entry, reason: 'nonstandard' });
      else if (position > maxLayoutPosition) fallback.push({ ...entry, reason: 'outside' });
      else {
        const records = entries.get(position);
        if (records) records.push(entry);
        else entries.set(position, [entry]);
      }
    }
  }
  for (const records of entries.values()) {
    if (records.length > 1) fallback.push(...records.map(entry => ({ ...entry, reason: 'conflict' as const })));
  }
  fallback.sort((a, b) => textOrder.compare(a.label, b.label) || byName(a.breaker, b.breaker));

  const slot = (position: number): PanelSlot => {
    const records = entries.get(position);
    return records?.length === 1 ? { position, kind: 'recorded', entry: records[0]! }
      : { position, kind: records ? 'conflict' : 'blank' };
  };
  const rows: PanelRow[] = [];
  const last = Math.max(0, ...entries.keys());
  const appendPair = (odd: number) => rows.push({ kind: 'pair', odd: slot(odd), even: slot(odd + 1) });
  for (let odd = 1; odd <= last;) {
    if (entries.has(odd) || entries.has(odd + 1)) {
      appendPair(odd);
      odd += 2;
      continue;
    }
    let next = odd + 2;
    while (next <= last && !entries.has(next) && !entries.has(next + 1)) next += 2;
    if ((next - odd) / 2 > maxShownBlankRows) rows.push({ kind: 'gap', from: odd, through: next - 1 });
    else for (let position = odd; position < next; position += 2) appendPair(position);
    odd = next;
  }
  return { rows, fallback };
}
