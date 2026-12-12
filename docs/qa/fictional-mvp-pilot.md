# Fictional MVP pilot receipt

- **Date:** 2026-12-12
- **Runtime tested:** [9d0aab2641e43cb8c74bbd5ffa60e78e2605deb5](https://github.com/luminari-gurus/breaker-guru/commit/9d0aab2641e43cb8c74bbd5ffa60e78e2605deb5)
- **Scope:** [MVP issue #13](https://github.com/luminari-gurus/breaker-guru/issues/13). Loopback only, with fictional floor plans, labels and evidence. No deployment or real household records.

## Chrome acceptance

Build and **28 model tests passed** under Node.js 26.12.1. The [browser witness](../../tests/directory.browser.mjs) passed in Chrome 159.0.8154.58 on macOS. It started in a **360×740 touch-emulated** context and restored a downloaded backup in a separate **1280×800 desktop** context. Neither context used an existing personal profile.

| Area | Evidence |
| --- | --- |
| Enter and find devices | Recorded an upstairs floor and room, saved a light with no breaker, then assigned and verified its link. Used panel-to-device and device-to-panel lookup; one circuit spanned two floors and showed placed and unplaced counts. Filters and selection stayed distinct from actual coverage. |
| Map and controls | Verified keyboard placement, touch inspection, zoom/pan/resize, persistence, and keep/clear on image replacement. Checked multiple switches controlling one light independently of its breaker. |
| Portable handoff | Downloaded a two-floor full workspace, then imported and reloaded it in the clean desktop context. Checked stable device IDs, exact normalized image dimensions, placement, switch links, inferred and verified assignments, and evidence. Canceled, damaged, stale and storage-denied restores preserved existing records. |
| Print and keyboard | Opened and closed the print preview from the keyboard. A 52-device, two-floor fixture generated a multi-page Letter PDF in memory. Print media exposed only the allowlisted directory, with repeated-header and row-break styles, not the app view, floor-plan images, evidence notes, or unrelated fields. Direct print without a preview showed guidance only. |
| Local failure behavior | Checked focus on the placement and review heading paths, restore/erase interactions, and denied writes. Startup with denied storage disabled editing. Local erase required typing DELETE and retained only a reset revision, preventing an older tab from saving its stale draft. |
| Network boundary | Passively observed all test browser contexts, without request blocking or interception. This run saw 909 same-origin static GET requests for app/fixture assets, no request payloads or data-bearing query strings, no WebSocket connections, and no unexpected or external requests. Plan previews and downloads used local Blob URLs. This covers the tested app flows, not browser or OS background traffic or a future host. |

## WebKit cross-check and limits

- The existing WebKit 27.2 build with Playwright 1.64.1 passed a separate compact smoke using fresh, isolated **persistent** profiles: 390×844 touch-emulated entry, a fictional 72×48 PNG and inferred outlet pin, and a full file backup restored into a clean 1280×800 profile. The pin and dimensions survived reload.
- An isolated **transient** profile of that same test engine rejected a normal IndexedDB image write (`UnknownError: Error preparing Blob/File data to be stored in object store`). The app reported that it did not save the plan, and the existing directory stayed intact. No assumption is made about physical Safari or its private browsing mode. Use a storage-capable profile for a pilot; do not treat browser storage as a backup.
- No physical-device, real Safari UI, screen-reader, or physical-printer validation was performed. No browser was installed for the pilot. No real-data pilot has been opened.

## Before real household use

Keep the published source and demos fictional. Use a dedicated, stable origin for a real-data pilot rather than a path on an origin shared with other apps. On the chosen real devices and browser profiles, verify that storing images works and a full export restores into a clean context with the expected records, plans, pins and relationships. Record-only files and the panel printout are not full backups. Browser data can be cleared or evicted, profiles do not sync, and an origin or profile change does not carry records with it. Use [the backup instructions](../../README.md#workspace-backups-and-local-deletion) to keep a private copy before migrating or entering time-consuming real records.
