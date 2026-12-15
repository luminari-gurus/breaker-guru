# Breaker Guru: Future work

Status: planning notes. This document captures feature opportunities beyond the
implemented MVP and active UX backlog (issues #43–#49). Nothing here describes
implemented behavior or changes Breaker Guru's core boundaries.

## Guardrails

Every future feature must preserve the project's foundational invariants:

- **Observation-only records:** Document what a homeowner has observed, never
  infer electrical topology, estimate loads, claim de-energized status, or give
  electrical work instructions.
- **Local-first and private by default:** Keep household data in local browser
  storage with `connect-src 'none'`, zero telemetry, no required accounts, and
  explicit allowlisted exports.
- **Data integrity and portability:** Version IndexedDB and portable backups
  independently, fail closed on unrecognized fields, and keep synthetic/fictional
  fixtures everywhere in the repository.

## Near-term feature opportunities

### 1. Printable 2-column panel-door card
Add a compact odd/even two-column print layout alongside the existing tabular
directory, formatted to print, trim, and tape inside an electrical panel door.
- Match the configured panel slot count (including recorded empty slots and
  linked 2-slot spans).
- Include the configured panel room name and group circuit summaries cleanly
  instead of repeating breaker details on every device row.
- Preserve the strict print allowlist (no floor plans, photos, switch links, or
  private evidence notes).

### 2. Multiple panels and subpanels
`Breaker.panelId` is already stored to support expansion beyond the single main
panel.
- Support adding named subpanels (for example: detached garage, basement,
  workshop, or generator transfer panel), each with its own optional room
  assignment, slot count, layout, and empty-slot marks.
- Support an optional *"Fed by breaker"* link to a feeder breaker in another
  panel without automatically inferring downstream assignments.
- Provide per-panel filtering, layout switching, and per-panel printouts.

### 3. Installable offline PWA
Homeowners often inspect panels and trace circuits in basements, garages, or
utility closets with poor or absent connectivity.
- Add a Web App Manifest and a minimal offline-first service worker that caches
  only same-origin static app assets.
- Keep `connect-src 'none'` intact with no background sync or external requests.

### 4. Device notes, verification dates, and electrical protection observations
Expand the observation model for common residential details noted in the
[MVP plan](mvp-plan.md#scope-decisions-and-follow-ups):
- **Device notes and verification dates:** Optional free-form notes per device
  (separate from circuit assignment evidence) and an optional `verifiedAt` date
  on verified assignments.
- **Breaker protection and form factor:** Optional observations such as
  Standard, GFCI, AFCI, Dual-function (AFCI/GFCI), Tandem/Quad, or Main.
- **GFCI protection relationships:** Optional upstream/downstream links between
  a GFCI receptacle (or breaker) and the outlets it protects, answering *"Which
  GFCI reset button restores this dead outlet?"* without implying circuit
  verification.
- **Split and half-switched receptacles:** Explicit observation fields for
  receptacles served by two circuits or split between constant and switched
  power, rather than overloading free-text names.

### 5. Coverage and mapping-gaps summary
Provide a lightweight summary strip showing inventory completeness at a glance
(for example: documented slots vs. configured size, Verified vs. Inferred vs.
Unassigned devices, unplaced devices, switches without targets, and breakers
without devices), with each count acting as a shortcut to the matching filtered
view.

## Longer-term / exploratory opportunities

### 6. Visual switch-control overlays and panel location pin
- When inspecting a switch or controlled fixture on a floor plan or room sketch,
  render optional dashed leader lines connecting the switch pin to its
  controlled device pins so multi-way lighting layouts are visually traceable.
- Allow placing a dedicated **Main panel** (or subpanel) marker on a floor plan
  or room sketch.

### 7. Local image preparation and optional PDF floor-plan import
- Add a zero-dependency local Canvas crop and 90° rotation step inside the
  floor-plan import preview for photographed paper blueprints.
- Evaluate a scoped local PDF-page rasterization spike (rendering a single
  chosen page locally to PNG/JPEG) only if it can stay lightweight and fully
  offline without weakening image size/dimension validation.

### 8. Passphrase-encrypted workspace backups
Because full backups contain private floor plans and notes, offer optional
client-side encryption (Web Crypto AES-GCM + PBKDF2) when exporting a full
workspace backup so users can more comfortably move files between phone and
desktop via cloud storage or email.

### 9. Fictional sample home loader and in-session Undo/Redo
- Provide a one-click **"Load fictional sample home"** action on an empty
  workspace (plus editable workspace nickname) so new users can explore linked
  breakers, map pins, room sketches, and switch controls immediately.
- Maintain a bounded in-memory Undo/Redo stack for quick recovery from
  accidental edits during an active session.

### 10. Read-only CSV and Markdown exports
Complement JSON backups and PDF printouts with a privacy-safe, record-only CSV
or Markdown circuit table export for spreadsheets or sharing a directory with an
electrician or home inspector.

## Explicitly out of scope

Consistent with the [MVP plan](mvp-plan.md), the following remain out of scope:
- Electrical load calculations, breaker sizing advice, or code-compliance checks.
- Live-wiring testing procedures or claims that any circuit is de-energized.
- Hosted accounts, automatic cloud sync, analytics, or smart-home integrations.
- Scale CAD wall drawing or automated blueprint recognition.
