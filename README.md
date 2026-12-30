# Breaker Guru

<img src="assets/breaker-guru-logo.png" alt="Breaker Guru mascot in electrical blueprint linework" width="160">

A home circuit directory that answers **“Which breaker serves this?”** and
**“What else is on that circuit?”**

**Status:** The local MVP passed a fictional-data pilot. Use fictional data
only; no real-house pilot or hosted service has been opened. Data does not
sync between profiles or devices. See the [pilot receipt](docs/qa/fictional-mvp-pilot.md)
and the historical [MVP plan](docs/mvp-plan.md). Current work is tracked in
[open issues](https://github.com/luminari-gurus/breaker-guru/issues).

## Try it locally

**Before upgrading a workspace from a build that uses IndexedDB version 7
or earlier:** In the older build, select **Download full workspace backup**
before opening the new build on the same origin (the same scheme, host,
and port). Keep the backup private and close the old app tabs. The new
build automatically upgrades that workspace to IndexedDB version 8.
Builds that only support version 7 or earlier cannot reopen it afterward.
If the older build cannot export a full backup, leave that workspace
untouched and try the new build in a separate origin or browser profile.

Use a separate origin or browser profile for private previews so they
do not upgrade or share another workspace. The commands below use port
4173; choose an unused port (`npm run serve -- 4174`) if that origin
already has a workspace.

With Node.js 24+ (the version CI uses, declared in `package.json` `engines`):

```sh
npm ci
npm run build
npm run serve
```

Visit **http://127.0.0.1:4173**. Add a sample floor, room, breaker, and
devices. In the breaker editor, enter one position per line (for example
`2` on one line and `4` on the next). A reading's amperage and pole count
can stay unknown. Add a device with or without an assigned room or breaker.
If its room is not listed, choose **New room…** and name it; the room and
device are saved together, and canceling adds neither.
When recording several devices in one room, use **Save & add another**; new
devices start on the last-used floor and room until you reload or filter by
another floor.
**Whole house**, at the top of the page, stacks every floor by its **Level**:
0 is ground level, higher numbers sit above it, and negative numbers sit
below it. Floors recorded before levels existed start at 0; choose **Edit**
on a floor to set its level. Floors that share a level are ordered by name.
Choose a floor, or step with **Up** and **Down**, to highlight it and show
its details and rooms below. The **Map** follows the same current floor,
so finish or cancel a pin edit before changing floors here.
Rooms from a floor's sketch appear on its slab; the drawing is not a measurement of the house.
Follow links in either direction and use the search and filters on
the device directory. Each room lists recorded device, circuit, and unassigned
counts from device links only. New rooms start on the current floor. **View devices** filters the directory to that
room, **View map** opens its floor, and recorded breakers in the room are
links. The room assigned to the main panel shows a **Main panel** badge.
**Filters and sorting** expands the filters and shows how
many are active. A device's details open directly below its card. A new or
different breaker link starts as inferred.
Once you have confirmed a link, select **Mark verified…** on that device and
add an optional evidence note. Devices are verified one at a time.

For several devices at once, filter by **Unassigned** confidence, choose
**Select** on each device, then choose **Review bulk assignment**. The preview includes
selected devices hidden by filters and stops if any device is already
assigned. The **Delete breaker** preview shows which devices will become
unassigned; deleting a breaker never deletes those devices. Devices,
rooms, and floors also show a confirmation preview before deleting:
deleting a device cleans up incoming switch links, deleting a room keeps
its devices unassigned to a room and removes any sketch rectangle (while
blocking deletion if the main panel is assigned there), and deleting a
floor keeps at least one floor and refuses orphaning the main panel room.

Data stays in this browser's IndexedDB for this origin; switching the host,
port or profile gives a separate workspace. Storage can be cleared or
evicted. The directory automatically upgrades older local-only records;
existing positions and links remain intact. If you have older directory
tabs open, close them and reload. When another tab in the same browser
profile saves first, this tab shows a banner with **Reload latest data**.
The notice stays inside the browser and carries only a revision ID. Reload
before editing again; a save from the older tab is refused so it cannot
overwrite newer changes. Unsaved drafts do not survive reload.

## Physical panel view

Choose **Configure main panel** to record the room where the panel is
located and, optionally, its numbered slot count (1–84). Leave the room
unassigned or the count blank if you do not know. **View assigned room**
opens the room record. The count is not a measurement of the panel.
Once a room is assigned, **Place panel on map** opens that room's floor so
you can tap the panel's location on its floor-plan image or room sketch. On a
sketch where the room is drawn, the preview starts in the middle of the room.
Nothing is stored until you save. **Show panel on map** then returns to the
pin, and **Move panel pin** above the map moves or clears it. Assigning the
panel to a different room clears the pin; the location is a record, not a
check that the pin is inside the room.
A configured view shows every numbered slot. Reducing the count cannot
remove recorded breaker positions or empty-slot marks; move or clear them
first. Labels outside the configured layout remain selectable below it.

The breaker directory is the default. Choose **Show panel layout** to see
recorded numbered positions with odds on the left and evens on the right.
With no count configured, the default view shows positions up to 42 and summarizes long stretches without records.
Non-numeric labels, out-of-range positions, and collisions (like `2` and
`02`) remain available below the grid and in the directory. Select a
position to open its circuit and navigate to connected devices. A blank
position means there is no record, not that a physical slot is empty.
Numbered labels suggest positions only until a position is explicitly recorded.
Choose a blank slot in the layout to record a breaker there, add a new one, or
mark it empty. Choose a slot with conflicting entries to record which breaker
is there, or a slot marked empty to clear its mark. **Confirm position…** turns a
suggestion into a recorded position after you review it. Two linked slots
appear as one block, and entered labels that differ from the recorded slots
are pointed out. You can also choose **Edit panel positions** to record one
slot or two linked slots.
For a linked pair, enter the upper slot; the next slot down in the same
column is two numbers higher. Choose **No recorded position** to clear a
breaker's placement without changing its entered labels. Use **Mark a slot
empty** or **Clear an empty mark** for a separate empty-slot observation.
Review the change before saving. Explicit records take precedence over
suggestions, and overlapping entered labels stay in the list. A linked pair describes recorded placement only,
not electrical pole count, wiring, or whether a position is safe.
The table and printout continue to use the original entered labels.

## Floor-plan images

Under **Floor plans**, choose a floor and then a fictional PNG or JPEG.
Images must be at most 8 MiB, 4,096 pixels on each side and 8 megapixels
total. The browser applies the file orientation and stores re-encoded pixels,
not the original image metadata. The plan is optional; it never prevents
using the directory. For replacements, compare the current and new images
before explicitly choosing how to handle placements. Keeping positions
uses the same relative image coordinates; clearing removes only pin
positions, not devices. Failed or canceled replacement leaves the previous
image and pins in place. Before saving an added or replacement image, the
preview checks whether the resulting workspace could still download a
complete backup, using the same 24 MiB image total and 32 MiB encoded-file
limits. If it could not, the preview warns and Cancel keeps the current
image and records. A directory-only backup does not include floor plans.
Choose **Remove floor-plan image** to review and
clear a floor's image and pins while keeping all directory records.

Use the map's **Placed on plan** and **Not on plan** lists to inspect, add or
edit devices without using the image. Select **Place pin** or **Move pin** to
edit a location deliberately. Tap the image to preview a location, or enter
horizontal and vertical percentages. Save to apply it, or choose **Clear
pin…** while editing a placed pin to remove only its map location without
deleting the device. The editor opens
directly above the map. Dragging, touch scrolling, or arrow keys pan an image;
the zoom buttons or Ctrl with the scroll wheel zoom it.
None of these move stored pins. A selected pin shows its device name; choose
**Show device names on the map** to label them all. Moving a device to a different floor clears its old location.

Select a breaker in the panel or inspect a device to see its circuit on
the map. A pressed circuit button clears that resolved circuit, including
when a linked device is selected. Panel layout keeps keyboard focus on the
exact slot or fallback label you chose. A selected pin shows its room,
recorded association, and confidence next to the map, with **Device
details** and **Place pin** or **Move pin**. Those actions record
observations only. Canceling a pin edit from that summary returns focus to
the same summary control. The floor breakdown shows total
placed and unplaced devices and identifies placed devices that are hidden
by the current filters. **Show on map** is available only for a placed
device. Map, device table, and panel share selection while keeping the map
floor and table filters you set; opening a filtered-out device's details
does not clear those filters.

A directory backup omits the image and is marked partial; the app blocks a
directory restore that would replace a workspace with a stored plan. Use
the full workspace backup to transfer plans. Keep test data fictional.

## Room sketches

Choose a floor with no image, then **Start blank room sketch**. Its fixed
artboard fits the page width and scrolls with the page. Pins keep the same
relative positions as the window changes. Markers use the same **Place
pin** controls as an image-based plan. Images on other floors keep their
zoom and pan controls; an image and a sketch cannot
replace each other on the same floor. **Remove empty room sketch** is
available only while that sketch has no rectangles, device pins, or panel pin; clear
pins and remove rectangles first if you want to remove the sketch.

Choose **Edit room sketch** to draw and name a new room or select an
existing room on that floor. Drag any corner to resize its rectangle;
the opposite corner stays put. Drag the room itself (on a
touchscreen, the round grip in its middle) or tap elsewhere on the grid to move it, or use the numbered fields to position and resize it.
Dragging snaps to the grid unless you turn off **Snap to the grid while
dragging**; the numbered fields always take exact values. Dots show where
device pins and the panel pin are. Changes remain a
draft until you save. Escape during a drag restores the pre-drag draft.

To use real measurements, choose **Set floor scale** and enter one known
width: the overall width of the rooms already drawn, or of the drawing area if
there are none. Setting a scale moves nothing. Rooms already drawn get
estimated dimensions, shown as “about”, until you enter or resize them.
**Edit room sketch** then takes lengths such as `12 ft 6 in`, `12' 6 1/2"`,
`12.5` or `3.8 m`, in place of drawing units, and draws every room on the floor
in proportion. Typed dimensions are kept exactly. Dragging a corner updates
them to the nearest inch or centimeter, or in steps of 1 ft or 0.25 m
while snapping is on. Moving a room does not change its dimensions. If a room does not
fit, **Zoom out** redraws the whole floor smaller: rooms and pins keep their
layout and real sizes. **Change floor scale** does the same directly. If the
scale itself is wrong, use **Remove scale** and set it again; this deletes
recorded dimensions but leaves the drawing alone.

Choose a room’s **Edit rectangle** button to select it directly. Cancel
leaves the saved geometry alone. **Remove rectangle…** removes only the
shape after confirmation. Device pins, circuit links, and the room record
remain. Dimensions are your own records, not a survey, and the drawing is
not a source of device assignments.

## Switch controls

Create a **Switch** device and choose **Manage switch controls** in its
details. Wiring role (such as 3-way) and control style (such as dimmer)
are independent and can both be unknown. A switch can control multiple
lights, outlets, or hardwired devices, and a device can list several
controlling switches. Switch cards summarize their recorded targets.

From a light, outlet, or hardwired device, open **View details** and choose
**Manage controlling switches**. Only recorded links start checked. Select
or clear switches, then choose **Save controlling switches** to update all
links to this device together. Other targets, roles, and styles stay intact.
Both editors group choices by floor and room and keep selections when
a search hides them. These relationships do not imply or change the
devices' breaker assignments or verification. Deleting a switch removes
only that switch and its links, not the devices it controlled.

The portable directory format does not yet carry switch roles, styles,
or links. If any are recorded, export is marked partial and directory-only
restore cannot replace that workspace. Use the full format to preserve
switch records.

## Print a panel directory

Choose **Preview panel print** in the Breakers panel. Review the labels and
areas before choosing **Print or save as PDF**. The printout shows breakers in
panel position order, with ratings (or recorded gaps), device names and
areas, and inferred versus verified links. Unassigned devices are counted
without listing their names. Photos, floor plans, placement data, switch
links, evidence notes, and unrelated workspace details are not included.
Avoid putting private details in the labels you intend to print. Printing
the ordinary app without an open preview does not print any workspace
records. Choose **Panel-door card** in the preview for a compact sheet to trim
and tape inside the panel door. It shows odd and even slots side by side,
including linked slots and recorded empty slots, up to the configured slot
count, with the panel's assigned room. Each circuit lists up to six devices by
area and counts the rest, including how many of those have inferred links. An
asterisk marks an inferred link and a dagger marks
a slot suggested by its label. Entries that do not fit a slot are listed below.
A panel with many slots or long names can take more than one page.
Both sheets show the local print date. Verified is a recorded observation, not
confirmation that a circuit is off or safe.
Neither sheet is an indication of live power or electrical safety.

## Workspace backups and local deletion

**Download full workspace backup** saves a local JSON file with directory
records and IDs, floor-plan images, room sketches with their scales and dimensions, placements, switch controls, panel settings, layout annotations, floor levels, and evidence.
It is not a panel printout and can contain sensitive details. Keep it
private; the app does not upload it. Move it to another browser by choosing
**Choose backup file**, reviewing the counts, and confirming replacement.
Restore does not merge. Imported image pixels are re-encoded locally to
discard incoming metadata, while preserving normalized dimensions.
Backup filenames end with the local date, such as
`breaker-guru-workspace-2026-01-31.json`. The backup section shows when this
browser last requested a complete backup and whether the workspace has
changed since. If another tab saved changes, a download from an older tab
still contains the records shown there and does not update the backup date.
Select **Reload latest data** and download again to include the changes.
If the browser cannot verify freshness, the download still uses the records
in this tab and leaves the backup date unchanged. Keep the file before reloading.
Partial directory backups do not count. The app cannot tell
whether the file was saved or still exists. The date and revision ID are kept
in this browser's local storage, not in the backup, and are cleared when you
delete the local workspace.
The full format limits files to 32 MiB and images to 24 MiB total. Adding or
replacing a floor-plan image warns first if the resulting workspace would
exceed those limits after encoding. New full
backups use version 7. Full v1–v6 files remain readable, but cannot replace
a workspace with floor levels other than 0. Versions 1 to 5 also cannot replace a floor scale,
versions 1 to 4 cannot replace a panel pin, and
versions 1 to 3 cannot replace main panel settings. Versions 1 and 2 also cannot replace
room sketches, and version 1 cannot replace explicit panel positions. The
restore preview includes panel settings, sketches and recorded slots.
For smaller record-only exports, the independently versioned legacy format
is still readable and limited to 1 MB. It omits images, room sketches, pins, switch
controls, panel settings, floor levels and layout annotations. Replacement is refused if those or
unrecognized data would be lost.

**Delete local workspace** requires typing DELETE in a confirmation. It
removes the directory, images and sketches in one local transaction, without
deleting files you previously downloaded. Keep a backup if you may want
to restore later. This version refuses full export, replacement or deletion
when it cannot account for data from an unsupported workspace version.

## Verify

Run `npm ci` first. Each command below starts with the full app build, so you
do not need to run `npm run build` separately:

- `npm test`: run `npm run build` (compile TypeScript, then copy the page,
  styles, and logo into `dist/`), then run the model tests against `dist/` with
  Node's test runner. It does not need Chrome.
- `npm run test:browser`: build and run the browser tests with installed
  Google Chrome and an ephemeral loopback server. It verifies touch-width
  entry, file transfer to a clean desktop context, printing, storage failure,
  and passive network observation. Chrome must already be installed; the
  tests do not download a browser or fall back to another one.

This repository is public. Use only fictional floor plans and panel data in
issues, screenshots, demos, and tests. Breaker Guru is a record of observations,
not proof that equipment is de-energized or safe to work on.
