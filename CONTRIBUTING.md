# Contributing to Breaker Guru

Breaker Guru is building a local-first directory for recorded home circuits.
The [MVP tracker](https://github.com/luminari-gurus/breaker-guru/issues/2)
lists what is in scope and which issues are ready to start. Read the
[MVP plan](docs/mvp-plan.md) for the data model and privacy boundaries.

## Pick up a task

1. Search open issues and PRs. Comment on an issue before starting so we can
   avoid duplicate work. If it has prerequisites, wait for them to land.
2. Fork the repository and branch from `main`. Keep the PR focused on one
   independently reviewable change, with a linked issue and clear test evidence.
3. Follow the local setup commands in the README once the app scaffold lands.
   Until then, there is no app build to run; check documentation links and
   formatting for docs-only contributions.
4. State what you tested and what you could not verify. Prefer unit tests;
   use focused browser checks for behavior such as persistence, touch, and
   import/restore that depends on a real browser.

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
