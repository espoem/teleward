# 17. Regenerated evidence

- Status: accepted
- Date: 2026-12-04

## Context

The README promises measured numbers: the Focus switch latency, the lab Web Vitals and the Lighthouse scores. A number typed into Markdown by hand drifts from the measurement, loses its date and environment, and cannot be told apart from an invented one. Production has not been deployed, so any production figure would be invented.

## Decision

- **The numbers are data.** `docs/evidence/measurements.json` holds each run with its date, the command that produced it and the environment it ran in. A `zod/mini` schema rejects a record without them.
- **A script renders the prose.** `node scripts/evidence.ts` records a run from the output of the existing measurement (the `FOCUS_SWITCH_LATENCY` lines of the Playwright run, the `.lighthouseci/` reports) and renders `docs/evidence/numbers.md`. The same text sits between two markers in `README.md`. The script prints nothing it did not read from a measurement output.
- **A test keeps the README honest.** `scripts/evidence.spec.ts` renders the data and fails when the README block or `numbers.md` differs, so editing a number by hand fails CI and a refreshed measurement is one command.
- **Production rows are marked, not filled.** The README shows "production: after the first deploy" with the runbook step that fills it. The record has no field for a production number until a deploy has produced one.
- **Lab is not field.** Lighthouse medians are labelled lab. They are not called p75, and INP is not claimed, because a lab run has no interaction (ADR 0013). The real p75 per route comes from the RUM pipeline after a deploy.
- **Links are checked offline.** `scripts/doc-links.ts` resolves every relative link in the tracked Markdown with `markdown-it` and runs as a test. lychee would add a binary and its lock entries for a check that needs only the file system. External URLs are not fetched.

## Consequences

- A new measurement means running the measurement, then `node scripts/evidence.ts focus <log>` or `lighthouse <dir>`, then committing the changed JSON, fragment and README together.
- The numbers vary between runs and machines. The runbook (section 11) keeps the spread of three runs; the README shows one dated run and says so.
- Anchors (`#section`) are not resolved by the link check. Links in this repository point at files.
- `markdown-it` is a new dev dependency of `scripts`. It was already in the lockfile through markdownlint-cli2.
