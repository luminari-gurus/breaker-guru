# Breaker Guru

<img src="assets/breaker-guru-logo.png" alt="Breaker Guru mascot in electrical blueprint linework" width="160">

A home circuit directory that answers **“Which breaker serves this?”** and
**“What else is on that circuit?”**

**Status:** Local directory prototype. Use fictional data only. There is no
backup, sync or hosted service. Floor-plan views and searchable tables are
planned in the [MVP roadmap](docs/mvp-plan.md).

## Try it locally

With Node.js 24+ and Python 3:

```sh
npm ci
npm run build
python3 -m http.server 4173 --bind 127.0.0.1 --directory dist
```

Visit **http://127.0.0.1:4173**. Add a sample breaker and an outlet,
select the breaker when saving the outlet, then follow the link on either
card to find the other. Edit the outlet to clear its assignment. The sample
home has a fixed ground floor and main panel. All links are inferred.

Data stays in this browser's IndexedDB for this origin; switching the host,
port or profile gives a separate workspace. Storage can be cleared or
evicted. If another tab saves first, reload before editing to avoid
overwriting newer changes. Unsaved drafts do not survive reload.

## Verify

- `npm test`: compile TypeScript and run model tests with Node's test runner.
- `npm run test:browser`: build and run one synthetic entry-point check with
  installed Google Chrome, an isolated browser context and an ephemeral
  loopback server. No browser download is needed when Chrome is installed.

This repository is public. Use only fictional floor plans and panel data in
issues, screenshots, demos, and tests. Breaker Guru is a record of observations,
not proof that equipment is de-energized or safe to work on.
