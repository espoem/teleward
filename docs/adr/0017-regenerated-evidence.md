# 17. Regenerated evidence

- Status: accepted
- Date: 2026-12-09

## Context

The README promises measured numbers: the Focus switch latency, the lab Web Vitals and the Lighthouse scores. A number typed into Markdown by hand drifts from the measurement, loses its date and environment, and cannot be told apart from an invented one. Production has not been deployed, so any production figure would be invented.

## Decision

- **The numbers are data.** `docs/evidence/measurements.json` holds each run with its date, the command that produced it and the environment it ran in. A `zod/mini` schema rejects a record without them.
- **A script renders the prose.** `node scripts/evidence.ts` records a run from the output of the existing measurement (the `FOCUS_SWITCH_LATENCY` lines of the Playwright run, the `.lighthouseci/` reports) and renders the Markdown between two markers in `README.md`. The script prints nothing it did not read from a measurement output.
- **A test keeps the README honest.** `scripts/evidence.spec.ts` renders the data and fails when the README block differs, so editing a number by hand fails CI and a refreshed measurement is one command.
- **Production rows are marked, not filled.** The README shows "production: after the first deploy" with the runbook step that fills it. The record has no field for a production number until a deploy has produced one.
- **Lab is not field.** Lighthouse medians are labelled lab. They are not called p75, and INP is not claimed, because a lab run has no interaction (ADR 0013). The real p75 per route comes from the RUM pipeline after a deploy.
- **Links are checked offline, against the git index.** `scripts/doc-links.ts` resolves every relative link and `#anchor` in the Markdown that git tracks or would add (`git ls-files --cached --others --exclude-standard`) with `markdown-it` and `github-slugger`, and runs as a test and a CI step. It compares paths with the index, not the file system, so a link with the wrong letter case fails on macOS as it does on Linux, and a link to an ignored or untracked file fails. `lychee --offline --include-fragments` was evaluated (it is in the mise registry as `aqua:lycheeverse/lychee`) and not used: it reads the file system, so it passes a wrong-case link on macOS and a link to a file that is not in the repository, which are the two failures that matter here. External URLs are not fetched.

## Consequences

- A new measurement means running the measurement, then `node scripts/evidence.ts focus <log>` or `lighthouse <dir>`, then committing the changed JSON (and, for Focus latency, the raw lines in `docs/evidence/focus-latency-raw.json`) and the README together.
- The numbers vary between runs and machines. The runbook (section 11) keeps the spread of three runs; the README shows one dated run and says so.
- The Lighthouse record keeps the summary and names the CI run whose artifact holds the reports (7 days of retention); only the Focus latency has a raw file in the repository.
- `markdown-it` and `github-slugger` are dev dependencies of `scripts`. `markdown-it` was already in the lockfile through markdownlint-cli2.
