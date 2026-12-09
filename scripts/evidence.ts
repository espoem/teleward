// The measured numbers in the README, kept as data and rendered from it. `docs/evidence/measurements.json` holds what
// the measurement commands printed (with the date, command and environment of each run); this script turns it into
// the Markdown fragment between the evidence markers of README.md, and `evidence.spec.ts` fails when the README
// differs from the rendering. The fragment has no file of its own: its links are relative to the README. See docs/adr/0017 and docs/runbooks/local.md, "Evidence".
//
//   node scripts/evidence.ts focus <log> --source local|ci [--date D] [--environment E] [--note N] [--missing engine:reason]
//                                                                                   record a Focus latency run and its samples
//   node scripts/evidence.ts lighthouse <dir> --source local|ci [--date D] ...      record a Lighthouse CI run
//   node scripts/evidence.ts render                                                 rewrite the README block (needs both)
//   node scripts/evidence.ts check                                                  exit 1 when they are stale
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, arch, release, type } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import * as z from 'zod/mini';
import { median, readRuns, type Run } from './lighthouse-summary.ts';

const root = resolve(import.meta.dirname, '..');
const MEASUREMENTS = 'docs/evidence/measurements.json';
const README = 'README.md';
const focusSamplesPath = (source: string) => `docs/evidence/focus-latency-${source}-samples.json`;
const lighthouseRunsPath = (source: string) => `docs/evidence/lighthouse-${source}-runs.json`;
export const START_MARKER = '<!-- evidence:start -->';
export const END_MARKER = '<!-- evidence:end -->';

const FOCUS_COMMANDS = {
	local: 'pnpm nx run web-e2e:e2e-media --output-style=static -- -g latency',
	ci: 'pnpm nx run web-e2e:e2e-media',
} as const;
const LIGHTHOUSE_COMMAND = 'pnpm lighthouse';

/**
 * Text that lands in Markdown prose: one line, no control character (C0, DEL, C1), and none of the characters that
 * could close a code span, a table cell or the evidence block (`|`, a backtick, `<`, `>`). A trimmed text is not empty.
 */
const Text = z.string().check(z.regex(/^[^\p{Cc}|`<>]+$/u), z.regex(/^\S(?:.*\S)?$/));
const Source = {
	// No `m` flag: `$` does not match before a trailing newline in JavaScript.
	measuredOn: z.string().check(z.regex(/^\d{4}-\d{2}-\d{2}$/)),
	command: Text,
	environment: Text,
};
const Percentiles = z.object({
	samples: z.int().check(z.positive()),
	p50: z.number().check(z.nonnegative()),
	p95: z.number().check(z.nonnegative()),
	max: z.number().check(z.nonnegative()),
});
const FocusRun = z.object({
	engine: z.string().check(z.regex(/^[a-z]+(?:-[a-z]+)*$/)),
	cold: Percentiles,
	warm: Percentiles,
});
const LighthousePage = z.object({
	path: z.string().check(z.regex(/^\/[A-Za-z0-9/_.-]*$/)),
	performance: z.int().check(z.minimum(0), z.maximum(100)),
	lcpMs: z.number().check(z.nonnegative()),
	cls: z.number().check(z.nonnegative()),
	tbtMs: z.number().check(z.nonnegative()),
});
const LighthouseSource = z.object({
	...Source,
	source: z.enum(['local', 'ci']),
	preset: z.enum(['desktop', 'mobile']),
	runsPerPage: z.int().check(z.positive()),
	pages: z.array(LighthousePage).check(z.minLength(1)),
});
export const Measurements = z.object({
	focusLatency: z
		.array(
			z.object({
				...Source,
				source: z.enum(['local', 'ci']),
				runs: z.array(FocusRun).check(z.minLength(1)),
				/** A browser the run could not measure, shown as "not measured (reason)". */
				notMeasured: z.optional(
					z.array(z.object({ engine: z.string().check(z.regex(/^[a-z]+(?:-[a-z]+)*$/)), reason: Text })),
				),
			}),
		)
		.check(z.minLength(1)),
	lighthouse: z.array(LighthouseSource).check(z.minLength(1)),
});
export type Measurements = z.infer<typeof Measurements>;
/** What the recorder reads: sections not yet measured are absent, and render and check refuse such a record. */
const Draft = z.partial(Measurements);
type Draft = z.infer<typeof Draft>;

/** Pads every cell to its column width, the layout oxfmt gives a Markdown table, so a formatter run changes nothing. */
function table(header: string[], rows: string[][]): string[] {
	const widths = header.map((cell, column) => Math.max(cell.length, 3, ...rows.map((row) => row[column]!.length)));
	const line = (cells: string[]) => `| ${cells.map((cell, column) => cell.padEnd(widths[column]!)).join(' | ')} |`;
	return [line(header), line(widths.map((width) => '-'.repeat(width))), ...rows.map(line)];
}

const ms = (value: number) => `${Math.round(value)} ms`;
const BROWSER_NAMES: Record<string, string> = { chromium: 'Chromium', firefox: 'Firefox', webkit: 'WebKit' };
const browser = (engine: string) => BROWSER_NAMES[engine.replace(/^media-/, '')] ?? engine;
const SOURCE_TITLE = { local: 'Local run', ci: 'CI run (GitHub-hosted runner)' } as const;

/** The Markdown fragment for the measurements: what was run, where, when, and what it printed. */
export function renderFragment(data: Measurements): string {
	const lines: string[] = [
		'### Focus switch latency',
		'',
		'A switch runs from the click to the first 720p frame presented; cold means nothing was preloaded, warm means the pointer rested on the Bed first. Each cell is the p50 or p95 of one run of 20 samples per mode, so it is one run and not an average of several. Method: [local runbook, section 11](docs/runbooks/local.md) and [ADR 0010](docs/adr/0010-grid-and-focus-switching.md).',
	];
	for (const focus of data.focusLatency) {
		lines.push(
			'',
			`**${SOURCE_TITLE[focus.source]}**, measured on ${focus.measuredOn} with \`${focus.command}\`. Environment: ${focus.environment}.`,
			'',
			...table(
				['Browser', 'Cold p50', 'Cold p95', 'Warm p50', 'Warm p95'],
				[
					...focus.runs.map((run) => [
						browser(run.engine),
						ms(run.cold.p50),
						ms(run.cold.p95),
						ms(run.warm.p50),
						ms(run.warm.p95),
					]),
					...(focus.notMeasured ?? []).map(({ engine, reason }) => [
						browser(engine),
						`not measured (${reason})`,
						'',
						'',
						'',
					]),
				],
			),
		);
	}
	lines.push(
		'',
		'### Lighthouse and lab Web Vitals',
		'',
		"Lab numbers, not field data: Lighthouse loads each page from a clean browser profile, so there is no user population and no interaction. It cannot measure INP; Total Blocking Time is its stand-in ([ADR 0013](docs/adr/0013-web-vitals-and-end-to-end-trace.md)). Each cell is the median of the runs per page. The performance score is Lighthouse's 0 to 100 category score; the only category run is performance.",
	);
	for (const run of data.lighthouse) {
		lines.push(
			'',
			`**${SOURCE_TITLE[run.source]}**, measured on ${run.measuredOn} with \`${run.command}\` (${run.preset} preset, ${run.runsPerPage} runs per page). Environment: ${run.environment}.`,
			'',
			...table(
				['Page', 'Performance score', 'LCP', 'CLS', 'TBT'],
				run.pages.map((page) => [
					`\`${page.path}\``,
					String(page.performance),
					ms(page.lcpMs),
					page.cls.toFixed(4),
					ms(page.tbtMs),
				]),
			),
		);
	}
	lines.push(
		'',
		'### Production',
		'',
		...table(
			['Measure', 'Value'],
			[
				[
					'Web Vitals p75 per route (real users)',
					'production: after the first deploy ([production runbook](docs/runbooks/production.md), steps 8 and 9)',
				],
				[
					'Focus switch latency over a real network',
					'production: after the first deploy ([production runbook](docs/runbooks/production.md), steps 8 and 9)',
				],
				[
					'Lighthouse on the deployed site',
					'production: after the first deploy ([production runbook](docs/runbooks/production.md), steps 8 and 9)',
				],
			],
		),
		'',
		'No AWS deploy has run yet, so these three rows hold no number. The RUM pipeline that fills the first one is built and tested ([ADR 0013](docs/adr/0013-web-vitals-and-end-to-end-trace.md)).',
		'',
	);
	return lines.join('\n');
}

/** Where the evidence block of a README starts and ends. */
function markerRange(readme: string): { start: number; end: number } {
	const start = readme.indexOf(START_MARKER);
	const end = readme.indexOf(END_MARKER);
	if (start === -1 || end === -1 || end < start) throw new Error(`README needs ${START_MARKER} and ${END_MARKER}`);
	return { start: start + START_MARKER.length, end };
}

/** Replaces the block between the markers of a README text with the fragment. */
export function spliceReadme(readme: string, fragment: string): string {
	const { start, end } = markerRange(readme);
	return `${readme.slice(0, start)}\n\n${fragment}\n${readme.slice(end)}`;
}

/** The text between the markers of a README, as {@link spliceReadme} wrote it. */
export function readmeBlock(readme: string): string {
	const { start, end } = markerRange(readme);
	return readme.slice(start, end);
}

const Samples = z.array(z.number().check(z.nonnegative())).check(z.minLength(1));
/** What the Focus test prints per browser: every sample, in ms. */
const FocusSamples = z.object({ engine: z.string(), unit: z.literal('ms'), cold: Samples, warm: Samples });
export type FocusSamples = z.infer<typeof FocusSamples>;
/** What the Focus test prints per browser as its own summary; it must agree with the samples. */
const FocusLine = z.object({ engine: z.string(), cold: Percentiles, warm: Percentiles });

const FOCUS_LINE = 'FOCUS_SWITCH_LATENCY ';
const SAMPLES_LINE = 'FOCUS_SWITCH_SAMPLES ';

/** The JSON after `prefix` on every line of a log that has it, parsed. A linear scan, no regex. */
function jsonLines(log: string, prefix: string): unknown[] {
	return log
		.split('\n')
		.map((line) => ({ line, at: line.indexOf(prefix) }))
		.filter(({ at }) => at !== -1)
		.map(({ line, at }) => JSON.parse(line.slice(at + prefix.length)) as unknown);
}

/** The nearest-rank percentile of sorted values, the rule `focus-grid.spec.ts` uses. */
const percentile = (sorted: number[], p: number) => sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!;
function percentilesOf(values: number[]): z.infer<typeof Percentiles> {
	const sorted = values.toSorted((a, b) => a - b);
	return {
		samples: sorted.length,
		p50: Math.round(percentile(sorted, 50)),
		p95: Math.round(percentile(sorted, 95)),
		max: Math.round(sorted.at(-1)!),
	};
}

/** The table values of each browser, computed from its samples. */
export function focusRunsOf(samples: readonly FocusSamples[]): z.infer<typeof FocusRun>[] {
	return samples.map(({ engine, cold, warm }) => ({ engine, cold: percentilesOf(cold), warm: percentilesOf(warm) }));
}

/**
 * The `FOCUS_SWITCH_SAMPLES {...}` lines of a Playwright log: exactly one per browser. Each must agree with the
 * `FOCUS_SWITCH_LATENCY` summary the test printed next to it.
 */
export function parseFocusLog(log: string): FocusSamples[] {
	const samples = jsonLines(log, SAMPLES_LINE).map((line) => z.parse(FocusSamples, line));
	const engines = samples.map((entry) => entry.engine);
	if (samples.length === 0) throw new Error('no FOCUS_SWITCH_SAMPLES line in the log');
	if (new Set(engines).size !== engines.length) {
		throw new Error(`more than one FOCUS_SWITCH_SAMPLES line for one browser: ${engines.join(', ')}`);
	}
	const summaries = jsonLines(log, FOCUS_LINE).map((line) => z.parse(FocusLine, line));
	const computed = focusRunsOf(samples);
	for (const summary of summaries) {
		const own = computed.find((run) => run.engine === summary.engine);
		if (
			!own ||
			JSON.stringify(own) !== JSON.stringify({ engine: summary.engine, cold: summary.cold, warm: summary.warm })
		) {
			throw new Error(`the samples of ${summary.engine} do not give the summary the test printed`);
		}
	}
	return samples;
}

/** What `lighthouse-summary.ts` reads from each report: the part of it the table uses. */
const LighthouseRuns = z.array(
	z.object({
		url: z.string(),
		score: z.number(),
		lcp: z.number(),
		cls: z.number(),
		tbt: z.number(),
	}),
);

/** The median per page of the runs, and how many runs each page had. Needs at least one run. */
export function summariseRuns(runs: Run[]): { pages: z.infer<typeof LighthousePage>[]; runsPerPage: number } {
	if (runs.length === 0) throw new Error('no Lighthouse reports');
	const paths = [...new Set(runs.map((run) => run.url))];
	const counts = new Set(paths.map((path) => runs.filter((run) => run.url === path).length));
	if (counts.size !== 1) throw new Error('every page needs the same number of runs');
	const pages = paths.map((path) => {
		const own = runs.filter((run) => run.url === path);
		return {
			path,
			performance: Math.round(median(own.map((run) => run.score)) * 100),
			lcpMs: Math.round(median(own.map((run) => run.lcp))),
			cls: Number(median(own.map((run) => run.cls)).toFixed(4)),
			tbtMs: Math.round(median(own.map((run) => run.tbt))),
		};
	});
	return { pages, runsPerPage: [...counts][0]! };
}

/** What a run of this script knows about the machine it measures on. */
export function describeMachine(): string {
	return `${type()} ${release()} ${arch()}, ${cpus()[0]?.model ?? 'unknown CPU'}, ${cpus().length} cores, Node ${process.version}`;
}

const today = () => new Date().toISOString().slice(0, 10);

function readDraft(): Draft {
	try {
		return z.parse(Draft, JSON.parse(readFileSync(join(root, MEASUREMENTS), 'utf8')));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
		throw error;
	}
}
function readMeasurements(): Measurements {
	return z.parse(Measurements, readDraft());
}
function writeDraft(data: Draft) {
	mkdirSync(join(root, 'docs/evidence'), { recursive: true });
	writeFileSync(join(root, MEASUREMENTS), `${JSON.stringify(z.parse(Draft, data), null, '\t')}\n`);
}
/**
 * What is stale in the committed evidence: the README block against the data, and every table value against the
 * committed samples it must be computed from. Empty when nothing is stale.
 */
export function staleReasons(data: Measurements, readme: string, readRaw: (path: string) => string): string[] {
	const stale: string[] = [];
	if (readmeBlock(readme) !== `\n\n${renderFragment(data)}\n`) {
		stale.push(`${README} differs from ${MEASUREMENTS}. Run: node scripts/evidence.ts render`);
	}
	for (const record of data.focusLatency) {
		const path = focusSamplesPath(record.source);
		const samples = z.parse(z.array(FocusSamples), JSON.parse(readRaw(path)));
		if (JSON.stringify(focusRunsOf(samples)) !== JSON.stringify(record.runs)) {
			stale.push(`${MEASUREMENTS} (${record.source} Focus latency) is not what ${path} gives`);
		}
	}
	for (const record of data.lighthouse) {
		const path = lighthouseRunsPath(record.source);
		const { pages, runsPerPage } = summariseRuns(z.parse(LighthouseRuns, JSON.parse(readRaw(path))));
		if (
			JSON.stringify({ pages, runsPerPage }) !==
			JSON.stringify({ pages: record.pages, runsPerPage: record.runsPerPage })
		) {
			stale.push(`${MEASUREMENTS} (${record.source} Lighthouse) is not what ${path} gives`);
		}
	}
	return stale;
}

/** Writes the README block; refuses a record that lacks a measurement. */
function render() {
	const fragment = renderFragment(readMeasurements());
	writeFileSync(join(root, README), spliceReadme(readFileSync(join(root, README), 'utf8'), fragment));
}

function main(argv: string[]) {
	const { values, positionals } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			date: { type: 'string', default: today() },
			environment: { type: 'string' },
			note: { type: 'string' },
			source: { type: 'string' },
			missing: { type: 'string', multiple: true, default: [] },
		},
	});
	const [command, input] = positionals;
	const environment = [values.environment ?? describeMachine(), values.note].filter(Boolean).join('; ');
	if (command === 'focus' && input) {
		const source = z.parse(z.enum(['local', 'ci']), values.source);
		const current = readDraft();
		const log = readFileSync(input, 'utf8');
		const samples = parseFocusLog(log);
		const runs = focusRunsOf(samples);
		const notMeasured = values.missing.map((entry) => {
			const [engine = '', ...reason] = entry.split(':');
			return { engine, reason: reason.join(':').trim() };
		});
		const entry = {
			measuredOn: values.date,
			command: FOCUS_COMMANDS[source],
			environment,
			source,
			runs,
			...(notMeasured.length > 0 ? { notMeasured } : {}),
		};
		const others = (current.focusLatency ?? []).filter((run) => run.source !== source);
		writeDraft({ ...current, focusLatency: [...others, entry].toSorted((a, b) => a.source.localeCompare(b.source)) });
		// The samples themselves, so `check` can compute the table values again.
		writeFileSync(join(root, focusSamplesPath(source)), `${JSON.stringify(samples)}\n`);
		console.log(`recorded the ${source} Focus latency of ${runs.length} browsers in ${MEASUREMENTS}`);
	} else if (command === 'lighthouse' && input) {
		const source = z.parse(z.enum(['local', 'ci']), values.source);
		const current = readDraft();
		const runs = readRuns(input);
		const { pages, runsPerPage } = summariseRuns(runs);
		const entry = {
			measuredOn: values.date,
			command: LIGHTHOUSE_COMMAND,
			environment,
			source,
			preset: 'desktop' as const,
			runsPerPage,
			pages,
		};
		const others = (current.lighthouse ?? []).filter((run) => run.source !== source);
		writeDraft({ ...current, lighthouse: [...others, entry].toSorted((a, b) => a.source.localeCompare(b.source)) });
		writeFileSync(join(root, lighthouseRunsPath(source)), `${JSON.stringify(runs)}\n`);
		console.log(`recorded the ${source} Lighthouse run of ${pages.length} pages in ${MEASUREMENTS}`);
	} else if (command === 'render') render();
	else if (command === 'check') {
		const stale = staleReasons(readMeasurements(), readFileSync(join(root, README), 'utf8'), (path) =>
			readFileSync(join(root, path), 'utf8'),
		);
		for (const reason of stale) console.error(`stale: ${reason}`);
		if (stale.length > 0) process.exitCode = 1;
	} else {
		console.error(
			'usage: evidence.ts focus <log> --source local|ci | lighthouse <dir> --source local|ci | render | check (record, then render)',
		);
		process.exitCode = 2;
	}
}

if (process.argv[1]?.endsWith('evidence.ts')) main(process.argv.slice(2));
