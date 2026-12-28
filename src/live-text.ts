// Replacing even identical text nodes can trigger another live-region announcement.
export function updateLiveText(region: HTMLElement, message: string) {
  if (region.textContent !== message) region.textContent = message;
}
