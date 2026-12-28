# Contributing to Breaker Guru

Breaker Guru is a local-first directory for recorded home circuits. The MVP is
built; current work is tracked in
[open issues](https://github.com/luminari-gurus/breaker-guru/issues). The
[README](README.md) describes current behavior. The [MVP plan](docs/mvp-plan.md)
is a historical record of the original scope and privacy boundaries, and
[future work](docs/future-work.md) collects ideas that are not yet implemented.

## Pick up a task

1. Search open issues and PRs. Comment on an issue before starting so we can
   avoid duplicate work. If it has prerequisites, wait for them to land.
2. Fork the repository and branch from `main`. Keep the PR focused on one
   independently reviewable change, with a linked issue and clear test evidence.
3. Follow [Set up and test](#set-up-and-test). For docs-only changes, check
   links and compare any commands with `package.json`; you do not need to run
   the app or browser tests locally.
4. State what you tested and what you could not verify. Prefer unit tests;
   use focused browser checks for behavior such as persistence, touch, and
   import/restore that depends on a real browser.

## Set up and test

Use Node.js 24+ — the version CI uses, declared in `package.json` `engines` —
and run `npm ci` once per checkout. To open the app, follow
[Try it locally](README.md#try-it-locally), which needs nothing beyond Node.js.
Before opening a new build on an origin that already has a
workspace, read the backup and upgrade note there.

| Command | What it does | Also needs |
| --- | --- | --- |
| `npm run build` | Compiles TypeScript and copies static files into `dist/` | Nothing |
| `npm run serve` | Serves `dist/` at http://127.0.0.1:4173, loopback only | A build in `dist/` |
| `npm test` | Runs the full app build, then the model tests against `dist/` | Nothing |
| `npm run test:browser` | Runs the full app build, then the browser tests | Installed Google Chrome |

A TypeScript error anywhere in the app fails `npm test` before any test runs.
Pull requests run the model and browser tests in the
[verify workflow](.github/workflows/verify.yml).

## Protect household data

- Use invented rooms, panel labels, photos, and floor plans in examples, tests
  and attachments. Never publish a real home's floor plan, panel photos,
  backup files, identifying notes, secrets or raw logs containing them.
- Keep the default experience local-first. Propose changes to data collection,
  network access, analytics, or external services in an issue before adding them.
- Treat circuit assignments as recorded observations. Keep unknown and inferred
  entries distinguishable; never suggest that a recorded assignment determines
  whether equipment is safe to work on.
- Report security and privacy vulnerabilities [privately](SECURITY.md), not
  through issues or pull requests.

## Work together

Be respectful, assume good intent, and focus feedback on the work. Harassment,
discrimination and disclosure of other people's private information aren't
welcome. Use GitHub's reporting tools for abusive content or conduct.

Contribute only material you have the right to share. The project uses the
[MIT License](LICENSE).
