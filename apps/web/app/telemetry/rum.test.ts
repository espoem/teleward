import { context, metrics, propagation, trace } from '@opentelemetry/api';
import { AggregationTemporality, InMemoryMetricExporter } from '@opentelemetry/sdk-metrics';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startRum, type RumHandle } from './rum';
import { withActionSpan } from './trace';

const exporters = () => ({
	spans: new InMemorySpanExporter(),
	metrics: new InMemoryMetricExporter(AggregationTemporality.DELTA),
});

describe('startRum', () => {
	let handle: RumHandle | undefined;
	const requests: { url: string; headers: Headers }[] = [];

	beforeEach(() => {
		requests.length = 0;
		// The page's own fetch, before the instrumentation wraps it.
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				requests.push({ url: String(input), headers: new Headers(init?.headers) });
				return new Response('{}', { status: 200 });
			}),
		);
	});

	afterEach(async () => {
		await handle?.shutdown();
		handle = undefined;
		trace.disable();
		context.disable();
		propagation.disable();
		metrics.disable();
		vi.unstubAllGlobals();
	});

	it('does not start for a page load that is not sampled', async () => {
		expect(await startRum({ path: '/rum', route: 'routes/home', sampleRate: 0, random: () => 0 })).toBeUndefined();
		expect(await startRum({ path: '/rum', route: 'routes/home', sampleRate: 0.5, random: () => 0.5 })).toBeUndefined();
		expect(trace.getTracerProvider().constructor.name).toMatch(/Proxy/);
	});

	it('starts for a sampled page load', async () => {
		handle = await startRum({
			path: '/rum',
			route: 'routes/home',
			sampleRate: 0.5,
			random: () => 0.49,
			exporters: exporters(),
		});
		expect(handle).toBeDefined();
	});

	it('puts a traceparent on a same-origin request and on no other', async () => {
		const { spans, metrics: metricExporter } = exporters();
		handle = await startRum({
			path: '/rum',
			route: 'routes/alerts',
			sampleRate: 1,
			exporters: { spans, metrics: metricExporter },
		});

		await withActionSpan('click acknowledge-alert', async () => {
			await fetch('/graphql', { method: 'POST' });
			await fetch(`${location.origin}/graphql`, { method: 'POST' });
			await fetch('https://login.example.invalid/oauth2/token', { method: 'POST' });
			await fetch('//login.example.invalid/oauth2/token', { method: 'POST' });
		});

		const traceparentOf = (url: string) =>
			requests.find((request) => request.url.endsWith(url))?.headers.get('traceparent');
		const sameOrigin = requests.filter((request) => !request.url.includes('invalid'));
		expect(sameOrigin).toHaveLength(2);
		for (const request of sameOrigin)
			expect(request.headers.get('traceparent')).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
		expect(traceparentOf('/oauth2/token')).toBeNull();
		for (const thirdParty of requests.filter((request) => request.url.includes('invalid'))) {
			expect(thirdParty.headers.has('traceparent')).toBe(false);
		}
	});

	it('does not trace its own exports', async () => {
		const { spans, metrics: metricExporter } = exporters();
		handle = await startRum({
			path: '/rum',
			route: 'routes/home',
			sampleRate: 1,
			exporters: { spans, metrics: metricExporter },
		});
		await fetch('/rum/v1/traces', { method: 'POST' });
		await fetch('/rum/v1/metrics', { method: 'POST' });
		expect(requests.every((request) => !request.headers.has('traceparent'))).toBe(true);
		await handle?.shutdown();
		handle = undefined;
		expect(spans.getFinishedSpans().filter((span) => JSON.stringify(span.attributes).includes('/rum/'))).toEqual([]);
	});
});
