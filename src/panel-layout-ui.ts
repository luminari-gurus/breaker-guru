import type { Breaker, Directory } from './model.js';
import { labelsMatchSlots } from './panel-edit.js';
import { breakerName, orderedPositions } from './query.js';
import { panelSlotLimit } from './panel-positions.js';
import { panelLayout, type PanelSlot } from './panel-layout.js';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, label?: string) => {
  const node = document.createElement(tag);
  if (label !== undefined) node.textContent = label;
  return node;
};

/** What to preselect when the position editor opens from a slot. */
export type SlotRequest = { slot: number; change: 'breaker' | 'unmark'; breakerId?: string; canAdd?: boolean };

export function focusPanelSlot(view: HTMLElement, slot: number) {
  const target = view.querySelector<HTMLButtonElement>('[data-slots~="' + slot + '"] button');
  target?.focus();
  return Boolean(target);
}

export function renderPanelLayout(view: HTMLElement, directory: Directory, activeId: string | undefined,
  selectCircuit: (id: string, layoutKey: string) => void, editSlot: (request: SlotRequest) => void) {
  const { rows, fallback } = panelLayout(directory);
  const summary = el('p', 'Numbered labels suggest positions when none were explicitly recorded. This directory is not a safety check.');
  const content: HTMLElement[] = [summary];
  const count = directory.panelSettings?.slotCount;
  if (count != null) content.push(el('p', 'Configured size: ' + count + (count === 1 ? ' slot.' : ' slots.')));

  const circuitButton = (breaker: Breaker, position: string, detail?: string) => {
    const button = el('button');
    button.type = 'button';
    button.className = 'secondary layout-circuit';
    const layoutKey = breaker.id + ':' + position;
    button.dataset.breaker = breaker.id;
    button.dataset.layoutKey = layoutKey;
    button.setAttribute('aria-pressed', String(breaker.id === activeId));
    button.onclick = () => selectCircuit(breaker.id, layoutKey);
    button.append(el('span', position), el('strong', breaker.name));
    if (detail) button.append(el('span', detail));
    button.append(el('span', breaker.amps === null ? 'Rating unknown' : breaker.amps + ' A'));
    return button;
  };
  const isLowerLinked = (slot: PanelSlot | null) =>
    slot?.kind === 'positioned' && slot.slots.length === 2 && slot.position === slot.slots[1];
  const renderSlot = (slot: PanelSlot | null) => {
    const cell = el('td');
    if (!slot) {
      cell.textContent = 'No slot';
      return cell;
    }
    const position = 'Slot ' + slot.position;
    cell.dataset.slots = String(slot.position);
    const edit = (label: string, style: string, request: Omit<SlotRequest, 'slot'>) => {
      const button = el('button', label);
      button.type = 'button';
      button.className = style;
      button.setAttribute('aria-haspopup', 'dialog');
      button.onclick = () => editSlot({ slot: slot.position, ...request });
      return button;
    };
    if (slot.kind === 'positioned') {
      const linked = slot.slots.length === 2;
      if (linked) cell.rowSpan = 2;
      cell.dataset.slots = slot.slots.join(' ');
      cell.append(circuitButton(slot.breaker, linked ? 'Linked slots ' + slot.slots.join(' and ') : position + ' · Recorded position',
        labelsMatchSlots(slot.breaker) ? undefined
          : 'Entered labels differ: ' + orderedPositions(slot.breaker).join(', ')));
    } else if (slot.kind === 'recorded') {
      const { breaker } = slot.entry;
      const confirm = edit('Confirm position…', 'link', { change: 'breaker', breakerId: breaker.id });
      confirm.setAttribute('aria-label', 'Confirm position… Slot ' + slot.position + ': ' + breakerName(breaker));
      cell.append(circuitButton(breaker, position + ' · Suggested by label'), confirm);
    } else {
      const descriptions = { empty: 'Recorded empty', conflict: 'Conflicting entries', blank: 'No record' };
      const actions = { empty: 'Change…', conflict: 'Resolve…', blank: 'Record…' };
      const button = edit('', 'layout-slot', {
        change: slot.kind === 'empty' ? 'unmark' : 'breaker',
        // A new breaker's label would not show at a slot that is marked empty or already contested.
        canAdd: slot.kind === 'blank',
      });
      button.append(el('span', position + ' · ' + descriptions[slot.kind]), el('strong', actions[slot.kind]));
      cell.append(button);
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
      if (row.kind === 'pair') {
        // The upper slot's cell spans both rows of a linked pair.
        for (const slot of [row.odd, row.even]) if (!isLowerLinked(slot)) line.append(renderSlot(slot));
      } else {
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
