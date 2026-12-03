import express from 'express';
import type { AddressInfo } from 'node:net';
import { createServer, type Server } from 'node:http';
import { collectorBase, createRumRouter, MAX_BODY_BYTES, WEB_VITAL_METRICS } from './rum-routes.js';

const trace = {
	resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), name: 'click' }] }] }],
};
const metric = (name: string) => ({ resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name }] }] }] });

interface Forwarded {
	url: string;
	init: RequestInit;
}

async function start(options: { collector?: string; fetch?: typeof fetch; ratePerMinute?: number } = {}) {
	const forwarded: Forwarded[] = [];
	const fakeFetch = (async (url: URL, init: RequestInit) => {
		forwarded.push({ url: String(url), init });
		return new Response('{}', { status: 200 });
	}) as unknown as typeof fetch;
	const app = express();
	app.use(
		'/rum',
		createRumRouter({
			collectorEndpoint: options.collector,
			fetch: options.fetch ?? fakeFetch,
			ratePerMinute: options.ratePerMinute,
		}),
	);
	const server: Server = createServer(app);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	return {
		forwarded,
		post: (path: string, body: string, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
			fetch(`${base}/rum${path}`, { method: 'POST', body, headers }),
		stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}

describe('the RUM endpoint', () => {
	let stop: (() => Promise<void>) | undefined;
	afterEach(async () => {
		await stop?.();
		stop = undefined;
	});

	it('forwards a trace to the collector with a content type and nothing else of the request', async () => {
		const rum = await start({ collector: 'http://collector.test:4318' });
		stop = rum.stop;
		const response = await rum.post('/v1/traces', JSON.stringify(trace), {
			'content-type': 'application/json',
			cookie: 'session=secret',
			authorization: 'Bearer secret',
			'x-forwarded-for': '203.0.113.9',
		});
		expect(response.status).toBe(204);
		const [call] = rum.forwarded;
		expect(call!.url).toBe('http://collector.test:4318/v1/traces');
		expect(call!.init.headers).toEqual({ 'content-type': 'application/json' });
		expect(JSON.parse(call!.init.body as string)).toEqual(trace);
		expect(call!.init.redirect).toBe('error');
	});

	it('forwards the Web Vitals metrics', async () => {
		const rum = await start({ collector: 'http://collector.test:4318/' });
		stop = rum.stop;
		for (const name of WEB_VITAL_METRICS)
			expect((await rum.post('/v1/metrics', JSON.stringify(metric(name)))).status).toBe(204);
		expect(rum.forwarded.map((call) => call.url)).toEqual(
			WEB_VITAL_METRICS.map(() => 'http://collector.test:4318/v1/metrics'),
		);
	});

	it('accepts and drops a report when no collector is configured', async () => {
		const rum = await start();
		stop = rum.stop;
		expect((await rum.post('/v1/traces', JSON.stringify(trace))).status).toBe(204);
		expect(rum.forwarded).toEqual([]);
	});

	it.each([
		['text/plain', 'text/plain', JSON.stringify(trace), 415],
		['no body', 'application/json', '', 400],
		['an array', 'application/json', '[]', 400],
		[
			'a trace id of the wrong length',
			'application/json',
			JSON.stringify({
				resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: 'a', spanId: 'b'.repeat(16), name: 'x' }] }] }],
			}),
			400,
		],
		[
			'a trace id with a trailing newline',
			'application/json',
			JSON.stringify({
				resourceSpans: [
					{ scopeSpans: [{ spans: [{ traceId: `${'a'.repeat(32)}\n`, spanId: 'b'.repeat(16), name: 'x' }] }] },
				],
			}),
			400,
		],
		[
			'an upper-case trace id',
			'application/json',
			JSON.stringify({
				resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: 'A'.repeat(32), spanId: 'b'.repeat(16), name: 'x' }] }] }],
			}),
			400,
		],
		[
			'a span name over 256 characters',
			'application/json',
			JSON.stringify({
				resourceSpans: [
					{ scopeSpans: [{ spans: [{ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), name: 'x'.repeat(257) }] }] },
				],
			}),
			400,
		],
		['an unknown top-level key', 'application/json', JSON.stringify({ ...trace, extra: 1 }), 400],
		[
			'201 spans',
			'application/json',
			JSON.stringify({
				resourceSpans: [
					{
						scopeSpans: [{ spans: Array.from({ length: 201 }, () => trace.resourceSpans[0]!.scopeSpans[0]!.spans[0]) }],
					},
				],
			}),
			400,
		],
		['a body over the limit', 'application/json', JSON.stringify({ ...trace, pad: 'x'.repeat(MAX_BODY_BYTES) }), 413],
	])('refuses %s', async (_name, contentType, body, status) => {
		const rum = await start({ collector: 'http://collector.test:4318' });
		stop = rum.stop;
		const response = await rum.post('/v1/traces', body, { 'content-type': contentType });
		expect(response.status).toBe(status);
		expect(rum.forwarded).toEqual([]);
	});

	it.each(['teleward.other', 'process.cpu', 'teleward.web_vital.lcp\n', ''])(
		'refuses the metric name %j',
		async (name) => {
			const rum = await start({ collector: 'http://collector.test:4318' });
			stop = rum.stop;
			expect((await rum.post('/v1/metrics', JSON.stringify(metric(name)))).status).toBe(400);
			expect(rum.forwarded).toEqual([]);
		},
	);

	it('answers a fixed problem when the collector fails, without its error text', async () => {
		const rum = await start({
			collector: 'http://collector.test:4318',
			fetch: (async () => {
				throw new Error('connect ECONNREFUSED 10.0.0.7:4318');
			}) as unknown as typeof fetch,
		});
		stop = rum.stop;
		const response = await rum.post('/v1/traces', JSON.stringify(trace));
		expect(response.status).toBe(502);
		const text = await response.text();
		expect(text).not.toMatch(/ECONNREFUSED|10\.0\.0\.7/);
		expect(JSON.parse(text)).toMatchObject({ status: 502, title: 'Bad Gateway' });
	});

	it('answers 502 when the collector answers an error status', async () => {
		const rum = await start({
			collector: 'http://collector.test:4318',
			fetch: (async () => new Response('x', { status: 500 })) as unknown as typeof fetch,
		});
		stop = rum.stop;
		expect((await rum.post('/v1/traces', JSON.stringify(trace))).status).toBe(502);
	});

	it('limits the rate per client', async () => {
		const rum = await start({ collector: 'http://collector.test:4318', ratePerMinute: 3 });
		stop = rum.stop;
		const statuses: number[] = [];
		for (let i = 0; i < 5; i++) statuses.push((await rum.post('/v1/traces', JSON.stringify(trace))).status);
		expect(statuses).toEqual([204, 204, 204, 429, 429]);
	});
});

describe('collectorBase', () => {
	it.each([
		['http://localhost:4318', 'http://localhost:4318/'],
		['http://localhost:4318/', 'http://localhost:4318/'],
		['http://localhost:4318/v1/traces', 'http://localhost:4318/'],
		['https://otlp.example/prefix/v1/traces/', 'https://otlp.example/prefix/'],
	])('turns %s into %s', (given, expected) => expect(collectorBase(given).href).toBe(expected));

	it.each(['file:///etc/passwd', 'ftp://x', 'localhost:4318', ''])('refuses %j', (given) => {
		expect(() => collectorBase(given)).toThrow(/./);
	});
});
