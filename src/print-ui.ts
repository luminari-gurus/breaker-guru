import { localDate } from './backup-recency.js';
import type { Directory } from './model.js';
import { panelCardProjection, type CardCircuit, type CardSlot, type PanelCard } from './panel-card.js';
import { panelPrintProjection, type PrintedDirectory } from './panel-print.js';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

function line(tag: string, value: string) {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
}

// Read at render time, so a preview left open past midnight prints the right day.
const printDate = () => line('p', 'Print date: ' + localDate(new Date()));
const verifiedMeaning = ' is a recorded observation, not confirmation that a circuit is off or safe.';

function renderDirectory(sheet: PrintedDirectory, container: HTMLElement) {
  container.replaceChildren(
    line('h2', sheet.panel + ' · Breaker directory'),
    printDate(),
    line('p', 'Recorded observations only. This directory is not a complete survey and does not show live electrical status or establish safety.'),
    line('p', 'Unassigned devices: ' + sheet.unassigned + ' · Inferred links (not verified): ' + sheet.inferred),
    line('p', 'Verified' + verifiedMeaning),
  );
  if (!sheet.breakers.length) {
    container.append(line('p', 'No breakers have been recorded.'));
    return;
  }
  const table = document.createElement('table');
  table.append(line('caption', 'Recorded breakers and devices'));
  const header = table.createTHead().insertRow();
  for (const title of ['Panel position', 'Breaker and rating', 'Recorded device and area', 'Confidence']) {
    const th = line('th', title);
    th.setAttribute('scope', 'col');
    header.append(th);
  }
  for (const breaker of sheet.breakers) {
    const group = table.createTBody();
    for (const device of breaker.devices.length ? breaker.devices : [null]) {
      const row = group.insertRow();
      const position = line('th', breaker.positions.join(', '));
      position.setAttribute('scope', 'row');
      row.append(position);
      const description = row.insertCell();
      description.append(line('strong', breaker.label));
      if (breaker.panelLabel) description.append(line('div', 'Panel label: ' + breaker.panelLabel));
      description.append(line('div', breaker.amps === null ? 'Rating not recorded' : breaker.amps + ' A'));
      if (breaker.poles !== null) description.append(line('div', breaker.poles + (breaker.poles === 1 ? ' pole' : ' poles')));
      const place = row.insertCell();
      if (device) {
        place.append(line('strong', device.name), line('div', [device.kind, device.floor, device.room].filter(Boolean).join(' · ')));
      } else place.textContent = 'No devices recorded on this breaker.';
      row.insertCell().textContent = device?.confidence ?? 'No recorded link';
    }
  }
  container.append(table);
}

function circuitLines(circuit: CardCircuit) {
  const heading = line('div', '');
  heading.append(line('strong', circuit.label), ' · ' + (circuit.amps === null ? 'Rating not recorded' : circuit.amps + ' A'));
  if (circuit.listedAt !== null) return [heading, line('div', 'Devices listed at slot ' + circuit.listedAt)];
  if (!circuit.areas.length) return [heading, line('div', 'No devices recorded')];
  const lines = [heading, ...circuit.areas.map(({ area, devices }) =>
    line('div', area + ': ' + devices.map(device => device.name + (device.inferred ? '*' : '')).join(', ')))];
  if (circuit.moreDevices) lines.push(line('div', '+ ' + circuit.moreDevices + ' more in the full directory (' + circuit.moreInferred + ' inferred)'));
  return lines;
}

function renderCard(card: PanelCard, container: HTMLElement) {
  const slotCells = (slot: CardSlot | null) => {
    if (!slot) return [];
    const number = document.createElement('th');
    const cell = document.createElement('td');
    if (slot.kind === 'none') {
      cell.textContent = 'No slot';
      return [number, cell];
    }
    number.scope = 'row';
    number.textContent = slot.slots.join(' & ');
    number.rowSpan = cell.rowSpan = slot.slots.length;
    if (slot.kind === 'circuit') {
      if (slot.suggested) number.append('†');
      cell.append(...circuitLines(slot.circuit));
      if (slot.enteredLabels) cell.append(line('div', 'Entered labels differ: ' + slot.enteredLabels.join(', ')));
    } else {
      cell.textContent = { empty: 'Recorded empty', conflict: 'Conflicting entries, listed below', blank: 'No record' }[slot.kind];
    }
    return [number, cell];
  };
  const count = card.slotCount === null ? 'Slot count not recorded' : card.slotCount + (card.slotCount === 1 ? ' slot' : ' slots');
  const content = [
    line('h2', card.panel + ' · Panel-door card'),
    printDate(),
    line('p', (card.location ? 'Location: ' + card.location : 'Location not recorded') + ' · ' + count),
  ];
  if (card.rows.length) {
    const table = document.createElement('table');
    table.className = 'panel-card';
    table.append(line('caption', 'Circuits by slot'));
    const header = table.createTHead().insertRow();
    for (const title of ['Slot', 'Odd (left)', 'Slot', 'Even (right)']) {
      const th = line('th', title);
      th.setAttribute('scope', 'col');
      header.append(th);
    }
    const body = table.createTBody();
    for (const row of card.rows) {
      const tr = body.insertRow();
      if (row.kind === 'pair') tr.append(...slotCells(row.odd), ...slotCells(row.even));
      else {
        const gap = tr.insertCell();
        gap.colSpan = 4;
        gap.textContent = 'Slots ' + row.from + '–' + row.through + ' · No records';
      }
    }
    content.push(table);
  } else content.push(line('p', 'No recorded positions fit the card.'));
  if (card.others.length) {
    const list = document.createElement('ul');
    for (const { enteredLabels, circuit } of card.others) {
      const item = document.createElement('li');
      item.append(line('div', 'Entered position: ' + enteredLabels.join(', ')), ...circuitLines(circuit));
      list.append(item);
    }
    content.push(line('h3', 'Entries without a slot on this card'), list);
  }
  if (card.inferred) content.push(line('p', '* Inferred link, not verified.'));
  if (card.rows.some(row => row.kind === 'pair' && [row.odd, row.even].some(slot => slot?.kind === 'circuit' && slot.suggested))) {
    content.push(line('p', '† Slot suggested by the entered label, not confirmed.'));
  }
  content.push(line('p', 'Verified (no asterisk)' + verifiedMeaning));
  content.push(line('p', 'Unassigned devices: ' + card.unassigned +
    '. Recorded observations only. This card is not a complete survey and does not show live electrical status or establish safety.'));
  container.replaceChildren(...content);
}

export function setupPanelPrint(current: () => Directory) {
  const launch = get<HTMLButtonElement>('open-print-preview');
  const dialog = get<HTMLDialogElement>('panel-print-preview');
  const preview = get('panel-preview-content');
  const output = get('panel-print-output');
  const cardFormat = get<HTMLInputElement>('panel-print-card');
  // Both formats come from the moment the preview opened.
  let snapshot: { directory: PrintedDirectory; card: PanelCard } | null = null;
  const render = (sheets: NonNullable<typeof snapshot>, container: HTMLElement) =>
    cardFormat.checked ? renderCard(sheets.card, container) : renderDirectory(sheets.directory, container);
  const printInstructions = () => output.replaceChildren(
    line('h2', 'Breaker Guru'),
    line('p', 'Open the panel print preview in Breaker Guru to print a directory. No workspace data was printed.'),
  );
  printInstructions();

  launch.onclick = () => {
    const directory = current();
    snapshot = { directory: panelPrintProjection(directory), card: panelCardProjection(directory) };
    render(snapshot, preview);
    dialog.showModal();
    get('panel-print-title').focus({ preventScroll: true });
    dialog.scrollTop = 0;
  };
  get('panel-print-format').onchange = () => { if (snapshot) render(snapshot, preview); };
  get('panel-print-cancel').onclick = () => dialog.close();
  get('panel-print-action').onclick = () => window.print();
  dialog.onclose = () => {
    snapshot = null;
    printInstructions();
    launch.focus();
  };
  window.addEventListener('beforeprint', () => {
    if (snapshot && dialog.open) render(snapshot, output);
    else printInstructions();
  });
  return () => { launch.disabled = false; };
}
