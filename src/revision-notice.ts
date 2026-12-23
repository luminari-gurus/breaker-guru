// Same-origin tabs only: BroadcastChannel never leaves the browser, and the
// message is an opaque revision, not workspace content. Notices are a courtesy;
// the revision check inside the IndexedDB transaction still guards every write.
type Revision = string | null;

// Opened on first use, and shared so a tab never hears its own writes.
let shared: BroadcastChannel | null = null;
function channel() {
  try { return shared ??= new BroadcastChannel('breaker-guru-revision'); }
  catch { return null; }
}

export function announceRevision(revision: Revision) {
  // The write has already committed, so a failed notice must not look like a failed save.
  try { channel()?.postMessage(revision); } catch { /* Other tabs still have the save-time check. */ }
}

export function onRevision(listener: (revision: Revision) => void) {
  channel()?.addEventListener('message', ({ data }) => {
    if (data === null || typeof data === 'string') listener(data);
  });
}

// Remembers the revisions this tab has held, so a late notice about one of
// them (or one that arrived while loading) is not mistaken for newer data.
export function staleTracker() {
  const held = new Set<Revision>();
  let latest: { revision: Revision } | null = null;
  return {
    hold: (revision: Revision) => { held.add(revision); },
    notice: (revision: Revision) => { latest = { revision }; },
    isStale: () => held.size > 0 && latest !== null && !held.has(latest.revision),
  };
}
