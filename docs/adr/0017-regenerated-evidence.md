# 17. Regenerated evidence

- Status: accepted
- Date: 2026-12-09

## Context

The README promises measured numbers: the Focus switch latency, the lab Web Vitals and the Lighthouse scores. A number typed into Markdown by hand drifts from the measurement, loses its date and environment, and cannot be told apart from an invented one. Production has not been deployed, so any production figure would be invented.

## Decision

- **The numbers are data.** `docs/evidence/measurements.json` holds each run with its date, the command that produced it and the environment it ran in. A `zod/mini` schema rejects a record without them. The samples behind each table value are committed next to it: `focus-latency-<source>-samples.json` (the 20 cold and 20 warm samples per browser, as the test printed them) and `lighthouse-<source>-runs.json` (the LCP, CLS, TBT and score of every Lighthouse run, from the CI artifact, which expires after seven days).
- **A script computes and renders.** `node scripts/evidence.ts` records a run from the output of the existing measurement (the `FOCUS_SWITCH_SAMPLES` lines of the Playwright run, the `.lighthouseci/` reports), computes the percentiles and medians from the samples, and renders the Markdown between two markers in `README.md`. Every number in the tables is computed from a sample or a run it read; the date comes from the clock and the machine description from the operating system, and both can be overridden on the command line.
- **`check` keeps the README honest.** `node scripts/evidence.ts check` runs in CI on every change. It renders the data and fails when the README block differs, and it computes every table value again from the committed samples and fails when one differs, so editing a number by hand, in the README or in the data, fails CI. `scripts/evidence.spec.ts` runs the same check and its inputs in the `scripts:test` target include the files it reads. What it cannot prove is that the samples came from a real run: the CI Focus samples can be compared with the job log, the local ones are the committed word of the person who ran them.
- **Production rows are marked, not filled.** The README shows "production: after the first deploy" with the runbook step that fills it. The record has no field for a production number until a deploy has produced one.
- **Lab is not field.** Lighthouse medians are labelled lab. They are not called p75, and INP is not claimed, because a lab run has no interaction (ADR 0013). The real p75 per route comes from the RUM pipeline after a deploy.
- **Links are checked offline, against the git index.** `scripts/doc-links.ts` resolves every relative link and `#anchor` in the Markdown that git tracks or would add (`git ls-files --cached --others --exclude-standard`) with `markdown-it` and `github-slugger`, and runs as a test and a CI step. It compares paths with the index, not the file system, so a link with the wrong letter case fails on macOS as it does on Linux, and a link to an ignored or missing file fails. A new file that is not yet added passes locally; on CI every file is tracked, so the check there is exact. Raw HTML links (`<a href>`, `<img src>`) are not parsed: a document that has one fails with its own reason, so none goes unchecked unseen. `lychee --offline --include-fragments` was evaluated (it is in the mise registry as `aqua:lycheeverse/lychee`) and not used: it reads the file system, so it passes a wrong-case link on macOS and a link to a file that is not in the repository, which are the two failures that matter here. External URLs are not fetched.

## Consequences

- A new measurement means running the measurement, then `node scripts/evidence.ts focus <log> --source local|ci` or `lighthouse <dir> --source local|ci`, then `node scripts/evidence.ts render`, then committing `measurements.json`, the changed samples file and the README together (section 24 of the local runbook has the commands).
- The numbers vary between runs and machines. The runbook (section 11) keeps the spread of three runs; the README shows one dated run and says so.
- The matrix test (`scripts/docs-index.spec.ts`) checks that each linked source file uses its technology in code, not in a comment or a string, by reading identifiers and imports through the TypeScript compiler; it fails when a linked file is reduced to a comment. It cannot tell that the file still works, only that the technology is still used there.
- `markdown-it` and `github-slugger` are dev dependencies of `scripts`. `markdown-it` was already in the lockfile through markdownlint-cli2.
