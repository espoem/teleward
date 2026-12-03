import * as z from 'zod/mini';
import { assertLocalEndpoint } from './endpoint-guard.ts';

// Prints the p75 of the Web Vitals per route as the Grafana dashboard computes it, by asking the Prometheus data source
// of the local Grafana (docs/runbooks/local.md, "Web Vitals in Grafana"). Read-only. Exit 1 when there is no data.

const grafana = process.env['GRAFANA_URL'] ?? 'http://127.0.0.1:3001';
assertLocalEndpoint(grafana, false);

const Answer = z.object({
	data: z.object({
		result: z.array(z.object({ metric: z.record(z.string(), z.string()), value: z.tuple([z.number(), z.string()]) })),
	}),
});

const VITALS = [
	{ name: 'LCP', metric: 'teleward_web_vital_lcp_milliseconds', unit: 'ms' },
	{ name: 'INP', metric: 'teleward_web_vital_inp_milliseconds', unit: 'ms' },
	{ name: 'CLS', metric: 'teleward_web_vital_cls', unit: '' },
] as const;

let rows = 0;
for (const vital of VITALS) {
	const query = `histogram_quantile(0.75, sum by (le, teleward_route) (last_over_time(${vital.metric}_bucket[24h])))`;
	const url = new URL('/api/datasources/proxy/uid/prometheus/api/v1/query', grafana);
	url.searchParams.set('query', query);
	const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
	if (!response.ok) throw new Error(`Grafana answered ${response.status}.`);
	for (const { metric, value } of z.parse(Answer, await response.json()).data.result) {
		console.log(
			`${vital.name} p75 ${(metric['teleward_route'] ?? 'unlabelled').padEnd(28)} ${Number(value[1]).toFixed(3)} ${vital.unit}`,
		);
		rows += 1;
	}
}
if (rows === 0) {
	console.error('No Web Vitals data yet. Load a page of the web app, then hide the tab or wait 30 s.');
	process.exitCode = 1;
}
