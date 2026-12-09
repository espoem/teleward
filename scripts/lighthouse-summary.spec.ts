import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRuns, summarise } from './lighthouse-summary.ts';

const report = (url: string, lcp: number, cls: number, tbt: number) =>
	JSON.stringify({
		finalDisplayedUrl: `http://localhost:4173${url}`,
		categories: { performance: { score: 0.99 } },
		audits: {
			'largest-contentful-paint': { numericValue: lcp },
			'cumulative-layout-shift': { numericValue: cls },
			'total-blocking-time': { numericValue: tbt },
		},
	});

describe('the Lighthouse summary', () => {
	it('reads every lhr file and prints each run and the median per page', () => {
		const dir = mkdtempSync(join(tmpdir(), 'lhci-'));
		writeFileSync(join(dir, 'lhr-1.json'), report('/', 600, 0.002, 0));
		writeFileSync(join(dir, 'lhr-2.json'), report('/', 900, 0.003, 10));
		writeFileSync(join(dir, 'lhr-3.json'), report('/', 640, 0.001, 0));
		writeFileSync(join(dir, 'lhr-4.json'), report('/en/directory', 210, 0.001, 0));
		writeFileSync(join(dir, 'manifest.json'), '[]');
		const runs = readRuns(dir);
		expect(runs).toHaveLength(4);
		const lines = summarise(runs);
		expect(lines).toHaveLength(6);
		expect(lines.find((l) => l.startsWith('median /  '))).toMatch(/LCP\s+640 ms\s+CLS 0\.0020\s+TBT\s+0 ms/);
		expect(lines.find((l) => l.startsWith('median /en/directory'))).toMatch(/LCP\s+210 ms/);
	});

	it('refuses a report without the three audits', () => {
		const dir = mkdtempSync(join(tmpdir(), 'lhci-'));
		writeFileSync(
			join(dir, 'lhr-1.json'),
			JSON.stringify({ finalDisplayedUrl: 'http://x/', categories: { performance: { score: 1 } }, audits: {} }),
		);
		expect(() => readRuns(dir)).toThrow(/./);
	});
});
