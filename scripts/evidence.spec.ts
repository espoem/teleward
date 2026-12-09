import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as z from 'zod/mini';
import {
	Measurements,
	parseFocusLog,
	rawFocusLines,
	readmeBlock,
	renderFragment,
	spliceReadme,
	summariseLighthouse,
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
const FOCUS_LINE_START = 'FOCUS_SWITCH_LATENCY ';
/** The fixture with the first Focus record changed. */
const withFocus = (change: object) => ({ ...fixture, focusLatency: [{ ...fixture.focusLatency[0]!, ...change }] });
const line = (engine: string, p50 = 90) =>
	`FOCUS_SWITCH_LATENCY ${JSON.stringify({ engine, unit: 'ms', cold: percentiles(p50, 100), warm: percentiles(30, 48) })}`;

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
	it('reads one line per browser out of a noisy Playwright log', () => {
		const log = [
			'> pnpm exec playwright test',
			`[chromium] ${line('media-chromium')}`,
			'ok 1',
			line('media-firefox', 80),
			'',
		].join('\n');
		expect(parseFocusLog(log).map((run) => run.engine)).toEqual(['media-chromium', 'media-firefox']);
	});

	it('scans a 50k-character line in under 200 ms', () => {
		const started = performance.now();
		for (const noise of ['a'.repeat(50_000), ' '.repeat(50_000), `${FOCUS_LINE_START}{${'} '.repeat(25_000)}`]) {
			try {
				parseFocusLog(noise);
			} catch {
				// A malformed or missing line is an error; only the time matters here.
			}
		}
		expect(performance.now() - started).toBeLessThan(200);
	});

	it('refuses a log without a line, with two lines for one browser, or with a malformed line', () => {
		expect(() => parseFocusLog('nothing here')).toThrow(/no FOCUS_SWITCH_LATENCY/);
		expect(() => parseFocusLog(`${line('media-webkit')}\n${line('media-webkit', 70)}`)).toThrow(/more than one/);
		expect(() => parseFocusLog('FOCUS_SWITCH_LATENCY {"engine":"media-webkit"}')).toThrow(/./);
		expect(() => parseFocusLog('FOCUS_SWITCH_LATENCY {not json}')).toThrow(/./);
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

describe('rawFocusLines', () => {
	it('keeps every key of each line verbatim, including the ones the table does not use', () => {
		const log = `noise\n${line('media-chromium')}\n`;
		expect(rawFocusLines(log)).toEqual([
			{ engine: 'media-chromium', unit: 'ms', cold: percentiles(90, 100), warm: percentiles(30, 48) },
		]);
	});
});

describe('summariseLighthouse', () => {
	it('takes the median of the runs of each page', () => {
		const dir = mkdtempSync(join(tmpdir(), 'evidence-'));
		writeFileSync(join(dir, 'lhr-1.json'), report('/', 0.99, 600, 0.002, 0));
		writeFileSync(join(dir, 'lhr-2.json'), report('/', 0.9, 900, 0.003, 10));
		writeFileSync(join(dir, 'lhr-3.json'), report('/', 0.98, 640.4, 0.001, 0));
		expect(summariseLighthouse(dir)).toEqual({
			runsPerPage: 3,
			pages: [{ path: '/', performance: 98, lcpMs: 640, cls: 0.002, tbtMs: 0 }],
		});
	});

	it('refuses a directory with no reports and pages with different run counts', () => {
		const empty = mkdtempSync(join(tmpdir(), 'evidence-'));
		expect(() => summariseLighthouse(empty)).toThrow(/no Lighthouse reports/);
		const uneven = mkdtempSync(join(tmpdir(), 'evidence-'));
		writeFileSync(join(uneven, 'lhr-1.json'), report('/', 1, 1, 0, 0));
		writeFileSync(join(uneven, 'lhr-2.json'), report('/', 1, 1, 0, 0));
		writeFileSync(join(uneven, 'lhr-3.json'), report('/x', 1, 1, 0, 0));
		expect(() => summariseLighthouse(uneven)).toThrow(/same number of runs/);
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

	it.each(['local', 'ci'] as const)(
		'has a raw %s Focus latency file that holds exactly the numbers of the table',
		(source) => {
			const raw = z.parse(
				z.array(z.object({ engine: z.string(), cold: z.looseObject({}), warm: z.looseObject({}) })),
				JSON.parse(readFileSync(join(root, `docs/evidence/focus-latency-${source}-raw.json`), 'utf8')),
			);
			const record = data.focusLatency.find((entry) => entry.source === source)!;
			expect(raw.map(({ engine, cold, warm }) => ({ engine, cold, warm }))).toEqual(
				record.runs.map(({ engine, cold, warm }) => ({ engine, cold, warm })),
			);
		},
	);

	it('records a measured date, command and environment for every run', () => {
		for (const run of [...data.focusLatency, ...data.lighthouse]) {
			expect(run.measuredOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			expect(run.command.length).toBeGreaterThan(0);
			expect(run.environment.length).toBeGreaterThan(0);
		}
	});
});
