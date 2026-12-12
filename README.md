# Breaker Guru

<img src="assets/breaker-guru-logo.png" alt="Breaker Guru mascot in electrical blueprint linework" width="160">

A home circuit directory that answers **“Which breaker serves this?”** and
**“What else is on that circuit?”**

**Status:** Local directory prototype. Use fictional data only. There is no
automatic sync or hosted service. See the [MVP roadmap](docs/mvp-plan.md).

## Try it locally

With Node.js 24+ and Python 3:

```sh
npm ci
npm run build
python3 -m http.server 4173 --bind 127.0.0.1 --directory dist
```

Visit **http://127.0.0.1:4173**. Add a sample floor, room, breaker, and
devices. In the breaker editor, enter one position per line (for example
`2` on one line and `4` on the next). A reading's amperage and pole count
can stay unknown. Add a device with or without an assigned room or breaker.
Follow links in either direction and use the search and filters on
the device directory. A new or different breaker link starts as inferred.
Edit the saved device again to mark the same link verified and add an
optional evidence note.

For several devices at once, filter by **Unassigned** confidence, select
the devices, then choose **Review bulk assignment**. The preview includes
selected devices hidden by filters and stops if any device is already
assigned. The **Delete breaker** preview shows which devices will become
unassigned; deleting a breaker never deletes those devices.

Data stays in this browser's IndexedDB for this origin; switching the host,
port or profile gives a separate workspace. Storage can be cleared or
evicted. The directory automatically upgrades older local-only records;
existing positions and links remain intact. If you have older directory
tabs open, close them and reload. If another tab saves first, reload
before editing again to avoid overwriting newer changes. Unsaved drafts
do not survive reload.

## Floor-plan images

Under **Floor plans**, choose a floor and then a fictional PNG or JPEG.
Images must be at most 8 MiB, 4,096 pixels on each side and 8 megapixels
total. The browser applies the file orientation and stores re-encoded pixels,
not the original image metadata. The plan is optional; it never prevents
using the directory. For replacements, compare the current and new images
before explicitly choosing how to handle placements. Keeping positions
uses the same relative image coordinates; clearing removes only pin
positions, not devices. Failed or canceled replacement leaves the previous
image and pins in place.

Use the map's **Placed on plan** and **Not on plan** lists to inspect, add or
edit devices without using the image. Select **Place pin** or **Move pin** to
edit a location deliberately. Tap the image to preview a location, or enter
horizontal and vertical percentages. Save to apply it. Touch scrolling or
arrow keys pan the focused map; zooming and resizing do not move stored
pins. Moving a device to a different floor clears its old location.

Select a breaker in the panel or inspect a device to see its circuit on
the map. The floor breakdown shows total placed and unplaced devices and
identifies placed devices that are hidden by the current filters. **Show on
map** is available only for a placed device. Map, device table, and panel
share selection while keeping the map floor and table filters you set;
opening a filtered-out device's details does not clear those filters.

A directory backup omits the image and is marked partial; the app blocks a
directory restore that would replace a workspace with a stored plan. Keep
examples fictional until an image-inclusive backup is available.

## Switch controls

Create a **Switch** device and choose **Manage switch controls** in its
details. Wiring role (such as 3-way) and control style (such as dimmer)
are independent and can both be unknown. A switch can control multiple
lights, outlets, or hardwired devices, and a device can list several
controlling switches. These relationships do not imply or change the
devices' breaker assignments or verification. Deleting a switch removes
only that switch and its links, not the devices it controlled.

The portable directory format does not yet carry switch roles, styles,
or links. If any are recorded, export is marked partial and directory-only
restore cannot replace that workspace. Use fictional examples until full
backup is available.

## Print a panel directory

Choose **Preview panel print** in the Breakers panel. Review the labels and
areas before choosing **Print or save as PDF**. The printout shows breakers in
panel position order, with ratings (or recorded gaps), device names and
areas, and inferred versus verified links. Unassigned devices are counted
without listing their names. Photos, floor plans, placement data, switch
links, evidence notes, and unrelated workspace details are not included.
Avoid putting private details in the labels you intend to print. Printing
the ordinary app without an open preview does not print any workspace
records. The sheet is not an indication of live power or electrical safety.

## Directory backup

**Download directory backup** saves a local JSON file with the directory
records and their IDs and links. It may contain private labels and evidence
notes. Share it only deliberately; the app does not upload it. Browser profiles
and devices have separate workspaces: transfer the file and choose
**Choose backup file** on the destination. Review the counts and confirm to
replace the contents, not merge them. Keep a copy of the destination's backup
first if you want to retain it.

The portable format has its own version, independent of the IndexedDB schema.
It carries directory rows only, not floor plans, photos, or switch controls, and accepts files up
to 1 MB. Records outside that format are flagged as incomplete on download;
replacement is refused if it could discard non-directory data. Any future
feature adding data outside the directory needs to preserve this guard and
cover its own backup behavior before real household use.

## Verify

- `npm test`: compile TypeScript and run model tests with Node's test runner.
- `npm run test:browser`: build and run one synthetic entry-point check with
  installed Google Chrome, an isolated browser context and an ephemeral
  loopback server. No browser download is needed when Chrome is installed.

This repository is public. Use only fictional floor plans and panel data in
issues, screenshots, demos, and tests. Breaker Guru is a record of observations,
not proof that equipment is de-energized or safe to work on.
