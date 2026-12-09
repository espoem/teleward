// Prints the LCP, CLS and TBT of every Lighthouse run in `.lighthouseci/`, and the median per page, so a CI log shows
// what the runner measured (lhci prints only failures). `node scripts/lighthouse-summary.ts [dir]`.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as z from 'zod/mini';

const Report = z.looseObject({
	finalDisplayedUrl: z.string(),
	categories: z.looseObject({ performance: z.looseObject({ score: z.number() }) }),
	audits: z.looseObject({
		'largest-contentful-paint': z.looseObject({ numericValue: z.number() }),
		'cumulative-layout-shift': z.looseObject({ numericValue: z.number() }),
		'total-blocking-time': z.looseObject({ numericValue: z.number() }),
	}),
});

export interface Run {
	url: string;
	/** The performance category score, 0 to 1. */
	score: number;
	lcp: number;
	cls: number;
	tbt: number;
}

export function readRuns(dir: string): Run[] {
	return readdirSync(dir)
		.filter((name) => /^lhr-.*\.json$/.test(name))
		.toSorted()
		.map((name) => {
			const { finalDisplayedUrl, categories, audits } = z.parse(
				Report,
				JSON.parse(readFileSync(join(dir, name), 'utf8')),
			);
			return {
				url: new URL(finalDisplayedUrl).pathname,
				score: categories.performance.score,
				lcp: audits['largest-contentful-paint'].numericValue,
				cls: audits['cumulative-layout-shift'].numericValue,
				tbt: audits['total-blocking-time'].numericValue,
			};
		});
}

export const median = (values: number[]) => {
	const sorted = values.toSorted((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

const line = (label: string, lcp: number, cls: number, tbt: number) =>
	`${label.padEnd(58)} LCP ${lcp.toFixed(0).padStart(5)} ms   CLS ${cls.toFixed(4)}   TBT ${tbt.toFixed(0).padStart(4)} ms`;

/** One line per run and one per page with the median, in a fixed-width table. */
export function summarise(runs: readonly Run[]): string[] {
	const lines: string[] = [];
	for (const url of new Set(runs.map((run) => run.url))) {
		const own = runs.filter((run) => run.url === url);
		for (const run of own) lines.push(line(`  run   ${url}`, run.lcp, run.cls, run.tbt));
		lines.push(
			line(
				`median ${url}`,
				median(own.map((run) => run.lcp)),
				median(own.map((run) => run.cls)),
				median(own.map((run) => run.tbt)),
			),
		);
	}
	return lines;
}

if (process.argv[1]?.endsWith('lighthouse-summary.ts')) {
	const runs = readRuns(process.argv[2] ?? '.lighthouseci');
	if (runs.length === 0) {
		console.error('no Lighthouse reports found');
		process.exitCode = 1;
	} else console.log(summarise(runs).join('\n'));
}
