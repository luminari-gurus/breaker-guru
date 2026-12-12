import type { Directory } from './model.js';
import { panelPrintProjection, type PrintedDirectory } from './panel-print.js';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

function line(tag: string, value: string) {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
}

function renderDirectory(sheet: PrintedDirectory, container: HTMLElement) {
  container.replaceChildren(
    line('h2', sheet.panel + ' · Breaker directory'),
    line('p', 'Recorded observations only. This directory is not a complete survey and does not show live electrical status or establish safety.'),
    line('p', 'Unassigned devices: ' + sheet.unassigned + ' · Inferred links (not verified): ' + sheet.inferred),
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

export function setupPanelPrint(current: () => Directory) {
  const launch = get<HTMLButtonElement>('open-print-preview');
  const dialog = get<HTMLDialogElement>('panel-print-preview');
  const preview = get('panel-preview-content');
  const output = get('panel-print-output');
  let snapshot: PrintedDirectory | null = null;
  const printInstructions = () => output.replaceChildren(
    line('h2', 'Breaker Guru'),
    line('p', 'Open the panel print preview in Breaker Guru to print a directory. No workspace data was printed.'),
  );
  printInstructions();

  launch.onclick = () => {
    snapshot = panelPrintProjection(current());
    renderDirectory(snapshot, preview);
    dialog.showModal();
    get('panel-print-title').focus({ preventScroll: true });
    dialog.scrollTop = 0;
  };
  get('panel-print-cancel').onclick = () => dialog.close();
  get('panel-print-action').onclick = () => window.print();
  dialog.onclose = () => {
    snapshot = null;
    printInstructions();
    launch.focus();
  };
  window.addEventListener('beforeprint', () => {
    if (snapshot && dialog.open) renderDirectory(snapshot, output);
    else printInstructions();
  });
  return () => { launch.disabled = false; };
}
