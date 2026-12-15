import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { readRuns } from './lighthouse-summary.ts';
import * as z from 'zod/mini';
import {
	Measurements,
	focusRunsOf,
	parseFocusLog,
	readmeBlock,
	renderFragment,
	spliceReadme,
	staleReasons,
	summariseRuns,
	START_MARKER,
	END_MARKER,
} from './evidence.ts';

const root = resolve(import.meta.dirname, '..');
const percentiles = (p50: number, p95: number) => ({ samples: 20, p50, p95, max: p95 + 5 });
const fixture: Measurements = {
	focusLatency: [
		{
			measuredOn: '2026-01-02',
			command: 'cmd',
			source: 'local',
			environment: 'a test machine',
			runs: [{ engine: 'media-chromium', cold: percentiles(90, 100), warm: percentiles(30, 48) }],
		},
	],
	lighthouse: [
		{
			measuredOn: '2026-01-03',
			command: 'pnpm lighthouse',
			environment: 'a test runner',
			source: 'ci',
			preset: 'desktop',
			runsPerPage: 3,
			pages: [{ path: '/', performance: 99, lcpMs: 640, cls: 0.0028, tbtMs: 0 }],
		},
	],
};
/** The fixture with the first Focus record changed. */
const withFocus = (change: object) => ({ ...fixture, focusLatency: [{ ...fixture.focusLatency[0]!, ...change }] });
/** Twenty samples whose nearest-rank p50 is `p50` and p95 is `p95`: ten at the median, nine up to p95, one more. */
const samplesFor = (p50: number, p95: number) =>
	[...Array(10).fill(p50 - 1), ...Array(9).fill(p50), p95 + 5].map(Number).toSorted((a, b) => a - b);
const samples = (engine: string, cold = samplesFor(90, 100), warm = samplesFor(30, 48)) => ({
	engine,
	unit: 'ms' as const,
	cold,
	warm,
});
/** The two lines the Focus test prints for one browser. */
const logLines = (entry: ReturnType<typeof samples>) =>
	[
		`FOCUS_SWITCH_LATENCY ${JSON.stringify({ unit: 'ms', ...focusRunsOf([entry])[0] })}`,
		`FOCUS_SWITCH_SAMPLES ${JSON.stringify(entry)}`,
	].join('\n');

/** The same JSON with every number raised by 1000: a change that no median or rounding hides. */
function raiseNumbers(node: unknown): unknown {
	if (typeof node === 'number') return node + 1000;
	if (Array.isArray(node)) return node.map(raiseNumbers);
	if (node !== null && typeof node === 'object') {
		return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, raiseNumbers(child)]));
	}
	return node;
}

describe('renderFragment', () => {
	const fragment = renderFragment(fixture);

	it('shows every measured value with its date, command and environment', () => {
		expect(fragment).toContain('**Local run**, measured on 2026-01-02 with `cmd`. Environment: a test machine.');
		expect(fragment).toMatch(/\| Chromium\s+\| 90 ms\s+\| 100 ms\s+\| 30 ms\s+\| 48 ms\s+\|/);
		expect(fragment).toContain('measured on 2026-01-03 with `pnpm lighthouse` (desktop preset, 3 runs per page)');
		expect(fragment).toMatch(/\| `\/`\s+\| 99\s+\| 640 ms\s+\| 0\.0028\s+\| 0 ms\s+\|/);
	});

	it('shows a browser that could not be measured as "not measured (reason)", never as a number', () => {
		const data = structuredClone(fixture);
		data.focusLatency[0]!.notMeasured = [{ engine: 'media-webkit', reason: 'the run timed out under load' }];
		const row = renderFragment(data)
			.split('\n')
			.find((text) => text.startsWith('| WebKit'));
		expect(row).toMatch(/\| WebKit\s+\| not measured \(the run timed out under load\)\s+\|/);
		expect(row).not.toMatch(/\d+ ms/);
	});

	it('marks production as not measured and never shows a production figure', () => {
		const production = fragment.slice(fragment.indexOf('### Production'));
		const values = production
			.split('\n')
			.filter((row) => row.startsWith('|'))
			.slice(2);
		expect(values).toHaveLength(3);
		for (const row of values) expect(row).toContain('production: after the first deploy');
		expect(production).not.toMatch(/\d+ ?ms|\d\.\d+/);
	});

	it('labels the Lighthouse numbers as lab data and does not call them p75', () => {
		const lab = fragment.slice(fragment.indexOf('### Lighthouse'), fragment.indexOf('### Production'));
		expect(lab).toContain('Lab numbers, not field data');
		expect(lab).not.toMatch(/p75/);
	});

	it('is stable: formatting the same data twice gives the same text', () => {
		expect(renderFragment(structuredClone(fixture))).toBe(fragment);
	});
});

describe('the measurement schema', () => {
	it.each([
		['a date without the day', { measuredOn: '2026-01' }],
		['a date with a trailing newline', { measuredOn: '2026-01-02\n' }],
		['an empty command', { command: '' }],
		['an empty environment', { environment: '' }],
	])('rejects %s', (_name, change) => {
		const data = withFocus(change);
		expect(() => z.parse(Measurements, data)).toThrow(/./);
	});

	it.each([
		['a newline', 'a\nb'],
		['a carriage return', 'a\rb'],
		['C0 (\\x01)', 'a\x01b'],
		['DEL (\\x7f)', 'a\x7fb'],
		['C1 (\\x85)', 'a\x85b'],
		['whitespace only', '   '],
		['leading whitespace', ' a'],
		['trailing newline', 'a\n'],
		['a pipe, which would split a table cell', 'a | b'],
		['a backtick, which would end a code span', 'a`b'],
		['an HTML comment, which could close the evidence block', 'a <!-- evidence:end -->'],
	])('rejects %s in the environment and in the command', (_name, text) => {
		for (const field of ['environment', 'command'] as const) {
			const data = withFocus({ [field]: text });
			expect(() => z.parse(Measurements, data)).toThrow(/./);
		}
	});

	it.each(['', 'x', '/ ', '/a b', '/a|b', '/a\n', '/a`b'])('rejects the Lighthouse page path %j', (path) => {
		const lighthouse = fixture.lighthouse[0]!;
		const page = { ...lighthouse.pages[0]!, path };
		expect(() => z.parse(Measurements, { ...fixture, lighthouse: [{ ...lighthouse, pages: [page] }] })).toThrow(/./);
	});

	it.each(['Chromium', 'chrome mium', 'a|b', 'a\n', ''])('rejects the browser name %j', (engine) => {
		const run = { engine, cold: percentiles(1, 2), warm: percentiles(1, 2) };
		expect(() => z.parse(Measurements, withFocus({ runs: [run] }))).toThrow(/./);
	});

	it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])('rejects a latency of %s', (value) => {
		const run = { engine: 'media-chromium', cold: { ...percentiles(1, 2), p95: value }, warm: percentiles(1, 2) };
		expect(() => z.parse(Measurements, withFocus({ runs: [run] }))).toThrow(/./);
	});

	it('rejects a Lighthouse score above 100 and a run set with no page', () => {
		const lighthouse = fixture.lighthouse[0]!;
		const page = { ...lighthouse.pages[0]!, performance: 101 };
		expect(() => z.parse(Measurements, { ...fixture, lighthouse: [{ ...lighthouse, pages: [page] }] })).toThrow(/./);
		expect(() => z.parse(Measurements, { ...fixture, lighthouse: [{ ...lighthouse, pages: [] }] })).toThrow(/./);
	});
});

describe('parseFocusLog', () => {
	it('reads one samples line per browser out of a noisy Playwright log', () => {
		const log = [
			'> pnpm exec playwright test',
			`[chromium] ${logLines(samples('media-chromium'))}`,
			'ok 1',
			logLines(samples('media-firefox', samplesFor(80, 120))),
			'',
		].join('\n');
		expect(parseFocusLog(log).map((run) => run.engine)).toEqual(['media-chromium', 'media-firefox']);
	});

	it('computes the nearest-rank percentiles from the samples', () => {
		const run = focusRunsOf([samples('media-chromium', [5, 1, 3, 2, 4], [10])])[0]!;
		expect(run.cold).toEqual({ samples: 5, p50: 3, p95: 5, max: 5 });
		expect(run.warm).toEqual({ samples: 1, p50: 10, p95: 10, max: 10 });
	});

	it('refuses samples that do not give the summary the test printed', () => {
		const entry = samples('media-webkit');
		const wrong = `FOCUS_SWITCH_LATENCY ${JSON.stringify({ ...focusRunsOf([entry])[0], cold: { samples: 20, p50: 1, p95: 2, max: 3 } })}\nFOCUS_SWITCH_SAMPLES ${JSON.stringify(entry)}`;
		expect(() => parseFocusLog(wrong)).toThrow(/do not give the summary/);
	});

	it('scans a long line once: no regex, one parse per marked line, work bounded by the input size', () => {
		// Deterministic stand-in for a timing check: a quadratic or backtracking scan would show up as regex execution
		// or as repeated passes over the line, not as wall-clock time that depends on how busy the runner is.
		const regexUse = [vi.spyOn(RegExp.prototype, 'exec'), vi.spyOn(RegExp.prototype, Symbol.match)];
		const parse = vi.spyOn(JSON, 'parse');
		const indexOf = vi.spyOn(String.prototype, 'indexOf');
		try {
			for (const noise of [
				(n: number) => 'a'.repeat(n),
				(n: number) => `FOCUS_SWITCH_SAMPLES {${'} '.repeat(n / 2)}`,
			]) {
				parse.mockClear();
				indexOf.mockClear();
				try {
					parseFocusLog(noise(100_000));
				} catch {
					// A malformed or missing line is an error; only the work done matters here.
				}
				// Two prefixes are searched on one line, and a marked line is parsed at most once.
				expect(indexOf.mock.calls.length).toBeLessThanOrEqual(4);
				expect(parse.mock.calls.length).toBeLessThanOrEqual(1);
			}
			for (const spy of regexUse) expect(spy).not.toHaveBeenCalled();
		} finally {
			vi.restoreAllMocks();
		}
	});

	it('refuses a log without a line, with two lines for one browser, or with a malformed line', () => {
		expect(() => parseFocusLog('nothing here')).toThrow(/no FOCUS_SWITCH_SAMPLES/);
		const twice = `${logLines(samples('media-webkit'))}\n${logLines(samples('media-webkit', samplesFor(70, 90)))}`;
		expect(() => parseFocusLog(twice)).toThrow(/more than one/);
		expect(() => parseFocusLog('FOCUS_SWITCH_SAMPLES {"engine":"media-webkit"}')).toThrow(/./);
		expect(() => parseFocusLog('FOCUS_SWITCH_SAMPLES {not json}')).toThrow(/./);
	});
});

const report = (url: string, score: number, lcp: number, cls: number, tbt: number) =>
	JSON.stringify({
		finalDisplayedUrl: `http://localhost:4173${url}`,
		categories: { performance: { score } },
		audits: {
			'largest-contentful-paint': { numericValue: lcp },
			'cumulative-layout-shift': { numericValue: cls },
			'total-blocking-time': { numericValue: tbt },
		},
	});

describe('summariseRuns', () => {
	it('takes the median of the runs of each page', () => {
		const dir = mkdtempSync(join(tmpdir(), 'evidence-'));
		writeFileSync(join(dir, 'lhr-1.json'), report('/', 0.99, 600, 0.002, 0));
		writeFileSync(join(dir, 'lhr-2.json'), report('/', 0.9, 900, 0.003, 10));
		writeFileSync(join(dir, 'lhr-3.json'), report('/', 0.98, 640.4, 0.001, 0));
		expect(summariseRuns(readRuns(dir))).toEqual({
			runsPerPage: 3,
			pages: [{ path: '/', performance: 98, lcpMs: 640, cls: 0.002, tbtMs: 0 }],
		});
	});

	it('refuses a directory with no reports and pages with different run counts', () => {
		const empty = mkdtempSync(join(tmpdir(), 'evidence-'));
		expect(() => summariseRuns(readRuns(empty))).toThrow(/no Lighthouse reports/);
		const uneven = mkdtempSync(join(tmpdir(), 'evidence-'));
		writeFileSync(join(uneven, 'lhr-1.json'), report('/', 1, 1, 0, 0));
		writeFileSync(join(uneven, 'lhr-2.json'), report('/', 1, 1, 0, 0));
		writeFileSync(join(uneven, 'lhr-3.json'), report('/x', 1, 1, 0, 0));
		expect(() => summariseRuns(readRuns(uneven))).toThrow(/same number of runs/);
	});
});

describe('spliceReadme', () => {
	const readme = `intro\n\n${START_MARKER}\nold\n${END_MARKER}\n\noutro\n`;

	it('replaces only the block between the markers, and the block reads back as written', () => {
		const next = spliceReadme(readme, 'NEW');
		expect(next.startsWith('intro')).toBe(true);
		expect(next.endsWith('\n\noutro\n')).toBe(true);
		expect(readmeBlock(next)).toBe('\n\nNEW\n');
		expect(spliceReadme(next, 'NEW')).toBe(next);
	});

	it('refuses a README without both markers in order', () => {
		expect(() => spliceReadme('no markers', 'x')).toThrow(/needs/);
		expect(() => spliceReadme(`${END_MARKER}\n${START_MARKER}`, 'x')).toThrow(/needs/);
	});
});

describe('the committed evidence', () => {
	const data = z.parse(Measurements, JSON.parse(readFileSync(join(root, 'docs/evidence/measurements.json'), 'utf8')));
	const fragment = renderFragment(data);

	it('is what the README shows: the table cannot be edited by hand', () => {
		expect(readmeBlock(readFileSync(join(root, 'README.md'), 'utf8'))).toBe(`\n\n${fragment}\n`);
	});

	const readRaw = (path: string) => readFileSync(join(root, path), 'utf8');

	it('has samples and runs that give every number of the tables', () => {
		expect(staleReasons(data, readFileSync(join(root, 'README.md'), 'utf8'), readRaw)).toEqual([]);
	});

	it('is stale when the committed samples or runs change', () => {
		const readme = readFileSync(join(root, 'README.md'), 'utf8');
		const focusPath = `docs/evidence/focus-latency-${data.focusLatency[0]!.source}-samples.json`;
		const lighthousePath = `docs/evidence/lighthouse-${data.lighthouse[0]!.source}-runs.json`;
		for (const path of [focusPath, lighthousePath]) {
			const stale = staleReasons(data, readme, (name) =>
				name === path ? JSON.stringify(raiseNumbers(JSON.parse(readRaw(name)))) : readRaw(name),
			);
			expect(stale.length).toBe(1);
			expect(stale[0]).toContain(path);
		}
		expect(staleReasons(data, readme.replace('| Chromium', '| Chromiun'), readRaw)).toHaveLength(1);
	});

	it('records a measured date, command and environment for every run', () => {
		for (const run of [...data.focusLatency, ...data.lighthouse]) {
			expect(run.measuredOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			expect(run.command.length).toBeGreaterThan(0);
			expect(run.environment.length).toBeGreaterThan(0);
		}
	});
});
