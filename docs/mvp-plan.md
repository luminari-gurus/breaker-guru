# Breaker Guru: MVP plan

Status: historical. The MVP has been built and passed a
[fictional-data pilot](qa/fictional-mvp-pilot.md). This is the original product
and engineering plan, kept for context; the app has since changed. See the
[README](../README.md) for current behavior and
[open issues](https://github.com/luminari-gurus/breaker-guru/issues) for
current work.

## Product goal

Make a home's electrical directory useful from either end: stand beside a
fixture and find its recorded breaker, or stand beside the panel and see
everything recorded on that circuit. A partially mapped home should still be
useful. Unknown and inferred assignments must never look verified. The app
documents observations; it does not determine electrical safety or instruct
users to test live wiring.

**Primary user:** A homeowner doing a room-by-room inventory on a phone, then
organizing and printing a directory on a larger screen.

**First-use test:** Using fictional data, create a floor, log an unmapped
outlet, create a breaker, connect the two, find both from either view, reopen
the browser and find the same information. Repeat across two floors and print
the panel directory without exposing the map.

## Core flows

1. **Start a home.** Use a sample home or start empty. Add a named floor and
   optionally an image. A mapless floor is useful: all records can be entered
   and edited from the table before a plan exists. Enter panel and breaker
   information at any point, without blocking room inventory.
2. **Walk a room.** Pick a floor and optional room, tap **Add**, then select
   Outlet, Light, Switch, Hardwired equipment, or Other. Name the point and
   optionally place it on the map. Save with no breaker. Keep the floor and
   room selected for the next point. Placement and dragging are explicit edit
   actions so that inspection and pan/zoom do not move pins accidentally.
3. **Record a circuit.** Enter the visible panel position, optional rating,
   existing panel label, and your readable label. Filter unmapped points
   and assign a batch in one operation, with a preview of the changes.
   Never promote multiple inferred links to verified as a side effect of
   assignment or reassign a point silently.
4. **Look up a device or a breaker.** Switch among Map, Table, and Panel.
   Preserve selected breaker, floor, search, and filters where applicable.
   On the map, selecting a breaker highlights recorded points and shows
   counts on other floors and in the unplaced list. In the table, a row
   opens the same details and offers **Show on map** only when placed.
5. **Share or move data deliberately.** Print a panel directory with panel,
   slot(s), rating, label, recorded areas/devices, and verification gaps.
   It excludes the map, photos, free-form notes, and identifying home
   details by default. A separate full backup explicitly includes images
   and notes. Preview both before exporting; do not upload either.

## Screens and interactions

| Surface | MVP behavior |
| --- | --- |
| Map | Floor picker; image or blank canvas; zoom, pan, pin placement; selected circuit highlight and named markers; accessible list of visible/unplaced points. Blueprint styling is an optional presentation, never necessary to read the plan. |
| Table | Search device, breaker or room; filter by floor, room, kind, circuit and confidence; sort by name, room, slot, type or confidence. Blank/unknown values are labeled and have deterministic placement. Mobile rows can stack without horizontal scrolling for common fields. |
| Panel | Breaker directory ordered by physical position, each with a list of recorded devices and an edit action. List, not a diagram pretending to match every panel. Include unassigned counts and filters for uncertain links. |
| Device details | Location, circuit assignment and evidence, optional notes, and separate controls/controlled-by lists. Show confirmation before destructive changes. Provide nameable controls and keyboard access to all map operations that affect data. |

Pin kind, selection, and confidence must have a label or symbol, not just
color. Touch targets and zoom controls must remain usable on a narrow phone.
Do not rely on hover or drag as the only way to edit a point.

## Proposed data model

| Record | Key fields and relationships |
| --- | --- |
| Home | Stable ID and optional nickname; no address needed. One home per local workspace in MVP. |
| Floor / room | Floor ID, label, order, optional plan asset. Room is an optional named label on its floor, not a polygon. |
| Plan asset | Local image blob, dimensions and stable ID. Writable inputs initially PNG/JPEG; PDF decisions below. |
| Point | ID, floor ID, optional same-floor room ID, kind, name, optional notes, nullable normalized image coordinates, optional circuit link. Table-only points have no coordinates. |
| Switch details | On a switch point, independently optional wiring role (single-pole, 3-way, 4-way, other) and control style (toggle, rocker, dimmer, smart, other). Unspecified values are unknown, not assertions. |
| Control link | Many-to-many switch-to-light/outlet/equipment relationship with optional notes. It does not imply a circuit assignment or update one. |
| Panel / breaker | Panel ID and nickname; breaker ID, panel ID, position label(s), optional amperage and pole count, recorded panel label and user label. Multiple positions can belong to one breaker. Store positions explicitly rather than inferring numbering layouts. Only one panel needs UI in MVP; retain panel IDs for later expansion. |
| Circuit assignment | Point ID, breaker ID, confidence (inferred or verified), optional evidence note and verification date. No link means unassigned. One link per point in MVP; editing the breaker link clears prior verification. |

**Invariants:** Stable IDs rather than display labels drive references. A
breaker cannot be deleted without previewing affected points and explicitly
unassigning them; never delete the devices. Deleting a switch removes its
control links, not the things it controls. Reject duplicate positions within
a panel, broken or cross-floor room references, and non-finite/out-of-bounds
coordinates. Unspecified amp ratings stay blank. Do not infer breaker
ratings, capacity, or circuit topology.

Pins use normalized image coordinates, with pan/zoom as a separate view
transform. Preserve locations through resizing. When replacing a floor image,
preview alignment and offer to keep or clear placements; clearing placements
keeps all associated records. Do not silently transpose coordinates onto a
different blueprint.

## Privacy, storage, and backup

- **Proposed default:** local-first browser app, TypeScript and IndexedDB,
  without accounts, sync, upload endpoints, analytics, third-party scripts, or
  runtime image CDN. Public source is separate from private household data.
  Use synthetic fixtures everywhere in the repo. A different browser profile,
  device, or origin will not automatically see a workspace.
- Store project records and image blobs locally. Use explicit transactions for
  linked edits and restore. Show clear errors when browser storage is denied,
  fills up, or cannot save; never imply an unsaved change persisted. Local
  storage is not a backup or protection against people with access to the
  browser profile.
- Accept a small allowlist of decoded image types and define byte/pixel limits
  before shipping. Never import SVG or render imported notes as HTML.
  Normalize imported photos locally to remove metadata where practical.
  Release object URLs when no longer used. Do not request an address or
  location permission.
- Version the portable backup and the database schema independently. Require
  structural validation, size limits, reference checks and an import summary
  before changing existing data. MVP restore supports creating/replacing one
  workspace with confirmation, not merging backups. Corrupt, unsupported,
  oversized or failed imports leave current data untouched. Include a visible
  **Delete local workspace** action with confirmation.
- Full backups contain the floor plan and can be sensitive even when they omit
  an address. Keep panel-only print/export separate. Dormant data protection,
  encrypted backup, household collaboration, and syncing are later decisions.

## Implementation and release sequence

Each row is an independently reviewable PR-sized increment or split if the
scope grows. Start with the directory; the map should be another way to work
with the same records, not a second data system.

| Increment | Deliverables | Acceptance gate |
| --- | --- | --- |
| 1. Directory model and working app skeleton | TypeScript web shell; synthetic fixture; local repository interface and IndexedDB; one floor, panel and device list wired end to end. | Refresh keeps edits; storage failure is visible; foreign keys and unknown ratings are tested. |
| 2. Panel and table workflow | Panel positions, breaker and point editors, sorting/search, assignment confidence, bulk assignment, unlink/delete confirmations. | One circuit can link devices on two floors; totals, confidence and old assignments remain correct after edits. |
| 3. Floor plan | Image import, placement/dragging, canvas transforms, circuit highlighting, map/table selection, and unplaced list. | Same pin survives zoom, resize and reload; another floor is discoverable from a selected breaker; essential actions also work from the accessible table. |
| 4. Switch mapping and directory export | Independent wiring role and control style, many-to-many controls, print view with a no-map/no-notes default. | Two switches can control one light without altering any breaker assignment; print preview covers unknown circuits without disclosing the plan. |
| 5. Backup and pilot | Versioned restore/backup and local deletion, synthetic demo, phone and desktop acceptance walkthrough, privacy review. | Restore in a clean profile reproduces IDs, links and images; invalid restore does not mutate existing data; no household data leaves the browser during the pilot. |

**Test strategy:** Unit-test validation, graph integrity, assignment updates,
sort/filter order, coordinate transforms, exports, and migrations. Add
component tests for selection, keyboard flows, and confirmation. Use a small
browser suite only where real browser behavior matters: image decode and pin
persistence across reload, and backup/restore between browser profiles.
Manually inspect print layout and a narrow phone view. Test with fictional data
only. Add no mapping, PDF, or state-management dependency until a spike shows
a clear need.

## Scope decisions and follow-ups

- **Plan input:** Recommend PNG/JPEG and table-only entry first. A short local
  PDF spike can test rendering only the selected page with acceptable size
  and performance. If it needs a large dependency, keep PDF conversion
  outside the first pilot. Room rectangles can be
  drawn to scale from entered dimensions (issue #64). Wall drawing and automatic plan
  extraction are out of scope.
- **Distribution:** Recommend a browser app first; installability/offline
  startup and native wrappers are follow-ups, distinct from local records.
  No public deployment is included in this planning milestone.
- **Later electrical detail:** Split or half-switched receptacles, multiple
  panels/homes, upstream GFCI relationships, guided evidence capture,
  attachment photos and panel image overlays. Do not represent those
  relationships with free-text parsing or guesses in v1.
- **Not planned:** Load estimates, electrical work instructions, automated
  breaker detection, and smart-home integrations.
- **Open pilot questions:** Are most first-use plans already PDFs? Is
  transferring a workspace manually between phone and desktop acceptable
  for the pilot? What exact fields belong on the printed panel directory?

**Recommended first build:** a one-floor, table-only inventory that can create
and persist one breaker and one point, link them, and show the same relationship
from either direction. Prove the model before adding map interactions.
