import { mainPanel, type Breaker, type Directory } from './model.js';
import { panelSlotLimit, type PhysicalSlots } from './panel-positions.js';
import { byName, textOrder } from './query.js';

const maxShownBlankRows = 3;

type Entry = { breaker: Breaker; label: string };
type Reason = 'nonstandard' | 'outside' | 'conflict' | 'explicit';
type Fallback = Entry & { reason: Reason };
type ExplicitSlot =
  | { position: number; kind: 'positioned'; breaker: Breaker; slots: PhysicalSlots }
  | { position: number; kind: 'empty' };
export type PanelSlot = ExplicitSlot
  | { position: number; kind: 'recorded'; entry: Entry }
  | { position: number; kind: 'blank' | 'conflict' };
export type PanelRow =
  | { kind: 'pair'; odd: PanelSlot; even: PanelSlot | null }
  | { kind: 'gap'; from: number; through: number };

export function panelLayout(directory: Directory): { rows: PanelRow[]; fallback: Fallback[] } {
  const limit = panelSlotLimit(directory);
  const configured = directory.panelSettings?.slotCount != null;
  const entries = new Map<number, Entry[]>();
  const fallback: Fallback[] = [];
  const explicit = new Map<number, ExplicitSlot>();
  const breakers = directory.breakers.filter(breaker => breaker.panelId === mainPanel.id);
  for (const position of directory.recordedEmptySlots ?? []) explicit.set(position, { position, kind: 'empty' });
  for (const breaker of breakers) {
    if (breaker.physicalSlots) {
      for (const position of breaker.physicalSlots) {
        explicit.set(position, { position, breaker, kind: 'positioned', slots: breaker.physicalSlots });
      }
    }
  }
  for (const breaker of breakers) {
    if (breaker.physicalSlots) continue;
    for (const label of breaker.positions) {
      const entry = { breaker, label };
      const position = /^[0-9]+$/.test(label) ? Number(label) : 0;
      if (position < 1) fallback.push({ ...entry, reason: 'nonstandard' });
      else if (position > limit) fallback.push({ ...entry, reason: 'outside' });
      // Labels cannot claim a slot that the user has explicitly recorded.
      // The conflicting breaker stays reachable by its original literal label.
      else if (explicit.has(position)) fallback.push({ ...entry, reason: 'explicit' });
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
    const actual = explicit.get(position);
    if (actual) return actual;
    const records = entries.get(position);
    return records?.length === 1 ? { position, kind: 'recorded', entry: records[0]! }
      : { position, kind: records ? 'conflict' : 'blank' };
  };
  const rows: PanelRow[] = [];
  const last = configured ? limit : Math.max(0, ...entries.keys(), ...explicit.keys());
  const occupied = (position: number) => entries.has(position) || explicit.has(position);
  const appendPair = (odd: number) => rows.push({ kind: 'pair', odd: slot(odd),
    even: configured && odd === limit ? null : slot(odd + 1) });
  for (let odd = 1; odd <= last;) {
    if (configured || occupied(odd) || occupied(odd + 1)) {
      appendPair(odd);
      odd += 2;
      continue;
    }
    let next = odd + 2;
    while (next <= last && !occupied(next) && !occupied(next + 1)) next += 2;
    if ((next - odd) / 2 > maxShownBlankRows) rows.push({ kind: 'gap', from: odd, through: next - 1 });
    else for (let position = odd; position < next; position += 2) appendPair(position);
    odd = next;
  }
  return { rows, fallback };
}
