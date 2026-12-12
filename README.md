# Breaker Guru

<img src="assets/breaker-guru-logo.png" alt="Breaker Guru mascot in electrical blueprint linework" width="160">

A home circuit directory that answers **“Which breaker serves this?”** and
**“What else is on that circuit?”**

**Status:** Local directory prototype. Use fictional data only. There is no
backup, sync or hosted service. Floor-plan views are
planned in the [MVP roadmap](docs/mvp-plan.md).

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

## Verify

- `npm test`: compile TypeScript and run model tests with Node's test runner.
- `npm run test:browser`: build and run one synthetic entry-point check with
  installed Google Chrome, an isolated browser context and an ephemeral
  loopback server. No browser download is needed when Chrome is installed.

This repository is public. Use only fictional floor plans and panel data in
issues, screenshots, demos, and tests. Breaker Guru is a record of observations,
not proof that equipment is de-energized or safe to work on.
