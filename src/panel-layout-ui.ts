import type { Breaker, Directory } from './model.js';
import { orderedPositions } from './query.js';
import { panelSlotLimit } from './panel-positions.js';
import { panelLayout, type PanelSlot } from './panel-layout.js';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, label?: string) => {
  const node = document.createElement(tag);
  if (label !== undefined) node.textContent = label;
  return node;
};

export function renderPanelLayout(view: HTMLElement, directory: Directory, activeId: string | undefined,
  selectCircuit: (id: string) => void) {
  const { rows, fallback } = panelLayout(directory);
  const summary = el('p', 'Numbered labels suggest positions when none were explicitly recorded. This directory is not a safety check.');
  const content: HTMLElement[] = [summary];
  const count = directory.panelSettings?.slotCount;
  if (count != null) content.push(el('p', 'Configured size: ' + count + (count === 1 ? ' slot.' : ' slots.')));

  const circuitButton = (breaker: Breaker, position: string, detail?: string) => {
    const button = el('button');
    button.type = 'button';
    button.className = 'secondary layout-circuit';
    button.setAttribute('aria-pressed', String(breaker.id === activeId));
    button.onclick = () => selectCircuit(breaker.id);
    button.append(el('span', position), el('strong', breaker.name));
    if (detail) button.append(el('span', detail));
    if (breaker.panelLabel) button.append(el('span', 'Panel label: ' + breaker.panelLabel));
    button.append(el('span', breaker.amps === null ? 'Rating unknown' : breaker.amps + ' A'));
    return button;
  };
  const renderSlot = (slot: PanelSlot | null) => {
    const cell = el('td');
    if (!slot) {
      cell.textContent = 'No slot';
      return cell;
    }
    const position = 'Slot ' + slot.position;
    if (slot.kind === 'positioned') {
      const description = slot.slots.length === 2 ? 'Linked slots ' + slot.slots.join(' and ') : 'Recorded position';
      cell.append(circuitButton(slot.breaker, position + ' · ' + description,
        'Entered labels: ' + orderedPositions(slot.breaker).join(', ')));
    } else if (slot.kind === 'recorded') {
      const { breaker, label } = slot.entry;
      cell.append(circuitButton(breaker, position, 'From entered label: ' + label));
    } else {
      const descriptions = { empty: 'Recorded empty', conflict: 'Conflicting entries', blank: 'No record' };
      cell.append(el('span', position + ' · ' + descriptions[slot.kind]));
    }
    return cell;
  };
  if (rows.length) {
    const table = el('table');
    table.className = 'layout-table';
    table.append(el('caption', 'Recorded panel layout'));
    const head = table.createTHead().insertRow();
    for (const label of ['Odd positions (left)', 'Even positions (right)']) {
      const column = el('th', label);
      column.scope = 'col';
      head.append(column);
    }
    const body = table.createTBody();
    for (const row of rows) {
      const line = body.insertRow();
      if (row.kind === 'pair') line.append(renderSlot(row.odd), renderSlot(row.even));
      else {
        const gap = line.insertCell();
        gap.colSpan = 2;
        gap.textContent = 'Positions ' + row.from + '–' + row.through + ' · No records';
      }
    }
    content.push(table);
  } else {
    content.push(el('p', 'No recorded positions fit this layout yet.'));
  }
  if (fallback.length) {
    const title = el('h3', 'Positions not shown in the layout');
    const list = el('ul');
    list.className = 'layout-fallback';
    const reasons = {
      nonstandard: 'Not a positive whole-number label',
      outside: 'Outside the displayed range (1–' + panelSlotLimit(directory) + ')',
      conflict: 'Matches another entry for the same slot',
      explicit: 'Label overlaps a recorded physical position',
    };
    for (const { breaker, label, reason } of fallback) {
      const item = el('li');
      item.append(circuitButton(breaker, 'Entered position: ' + label), el('span', reasons[reason]));
      list.append(item);
    }
    content.push(title, list);
  }
  view.replaceChildren(...content);
}
