import express from 'express';
import type { AddressInfo } from 'node:net';
import { createServer, type Server } from 'node:http';
import {
	collectorBase,
	createRumRouter,
	MAX_BODY_BYTES,
	ROUTE_ATTRIBUTE,
	RUM_SERVICE_NAME,
	WEB_VITAL_METRICS,
} from './rum-routes.js';

const trace = {
	resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), name: 'click' }] }] }],
};
const point = (route: string) => ({
	timeUnixNano: '1700000000000000000',
	count: 2,
	sum: 3100.5,
	bucketCounts: [0, 1, 1],
	explicitBounds: [2500, 4000],
	attributes: [{ key: ROUTE_ATTRIBUTE, value: { stringValue: route } }],
});
const metricBody = (name: string, points = [point('routes/directory')]) => ({
	resourceMetrics: [
		{
			scopeMetrics: [{ metrics: [{ name, unit: 'ms', histogram: { aggregationTemporality: 1, dataPoints: points } }] }],
		},
	],
});
const metric = (name: string) => metricBody(name);
const spanBody = (span: Record<string, unknown>) => ({
	resourceSpans: [
		{ scopeSpans: [{ spans: [{ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), name: 'click', ...span }] }] },
	],
});

const fromClient = (ip: string) => ({ 'content-type': 'application/json', 'x-forwarded-for': ip });
const serverResource = { attributes: [{ key: 'service.name', value: { stringValue: RUM_SERVICE_NAME } }] };

interface Forwarded {
	url: string;
	init: RequestInit;
}

async function start(
	options: { collector?: string; fetch?: typeof fetch; ratePerMinute?: number; trustProxyHops?: number } = {},
) {
	const forwarded: Forwarded[] = [];
	const fakeFetch = (async (url: URL, init: RequestInit) => {
		forwarded.push({ url: String(url), init });
		return new Response('{}', { status: 200 });
	}) as unknown as typeof fetch;
	const app = express();
	if (options.trustProxyHops) app.set('trust proxy', options.trustProxyHops);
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
		expect(JSON.parse(call!.init.body as string)).toEqual({
			resourceSpans: [{ ...trace.resourceSpans[0], resource: serverResource }],
		});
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

	it('forwards nothing the schema does not name, and names the resource itself', async () => {
		const rum = await start({ collector: 'http://collector.test:4318' });
		stop = rum.stop;
		const hostile = {
			resourceSpans: [
				{
					evilResource: 1,
					resource: { attributes: [{ key: 'service.name', value: { stringValue: 'teleward-api' } }], evil: 1 },
					scopeSpans: [
						{
							evilScope: 1,
							spans: [
								{
									traceId: 'a'.repeat(32),
									spanId: 'b'.repeat(16),
									name: 'click',
									evilSpan: 'EXTRA',
									attributes: [{ key: 'ok.key', value: { stringValue: 'v', evilValue: 1 }, evilAttribute: 1 }],
								},
							],
						},
					],
				},
			],
		};
		const response = await rum.post('/v1/traces', JSON.stringify(hostile));
		expect(response.status).toBe(204);
		const sent = rum.forwarded[0]!.init.body as string;
		expect(sent).not.toMatch(/evil|EXTRA|teleward-api/i);
		expect(JSON.parse(sent).resourceSpans[0].resource).toEqual(serverResource);
	});

	it('forwards the metric whitelist only, whatever the client adds', async () => {
		const rum = await start({ collector: 'http://collector.test:4318' });
		stop = rum.stop;
		const body = metricBody('teleward.web_vital.lcp');
		const hostile = {
			...body,
			resourceMetrics: [
				{
					evil: 1,
					resource: { attributes: [{ key: 'service.name', value: { stringValue: 'teleward-api' } }] },
					scopeMetrics: body.resourceMetrics[0]!.scopeMetrics.map((scope) => ({
						...scope,
						metrics: scope.metrics.map((m) => ({
							...m,
							evilMetric: 1,
							histogram: { ...m.histogram, evilHistogram: 1, dataPoints: [{ ...point('root'), evilPoint: 1 }] },
						})),
					})),
				},
			],
		};
		expect((await rum.post('/v1/metrics', JSON.stringify(hostile))).status).toBe(204);
		const sent = rum.forwarded[0]!.init.body as string;
		expect(sent).not.toMatch(/evil|teleward-api/);
		expect(JSON.parse(sent).resourceMetrics[0].resource).toEqual(serverResource);
	});

	it.each([
		['an all-zero trace id', spanBody({ traceId: '0'.repeat(32) })],
		['an all-zero span id', spanBody({ spanId: '0'.repeat(16) })],
		['an all-zero parent span id', spanBody({ parentSpanId: '0'.repeat(16) })],
		['a control character in the span name', spanBody({ name: 'a\u0001b' })],
		['a C1 control character in the span name', spanBody({ name: 'a\u0085b' })],
		['an attribute key with a control character', spanBody({ attributes: [{ key: 'a\nb', value: {} }] })],
		[
			'more than 32 attributes',
			spanBody({ attributes: Array.from({ length: 33 }, (_, i) => ({ key: `k${i}`, value: {} })) }),
		],
		['a non-numeric start time', spanBody({ startTimeUnixNano: 'xxxxxxxxxx' })],
		['a span kind out of range', spanBody({ kind: 9 })],
		[
			'101 spans',
			{
				resourceSpans: [
					{
						scopeSpans: [
							{ spans: Array.from({ length: 101 }, () => spanBody({}).resourceSpans[0]!.scopeSpans[0]!.spans[0]) },
						],
					},
				],
			},
		],
		['an unknown top-level key', { ...spanBody({}), evilTop: 1 }],
		['5 resource entries', { resourceSpans: Array.from({ length: 5 }, () => spanBody({}).resourceSpans[0]) }],
	])('refuses %s', async (_name, body) => {
		const rum = await start({ collector: 'http://collector.test:4318' });
		stop = rum.stop;
		expect((await rum.post('/v1/traces', JSON.stringify(body))).status).toBe(400);
		expect(rum.forwarded).toEqual([]);
	});

	it.each([
		['an unknown label key', [{ ...point('root'), attributes: [{ key: 'user.id', value: { stringValue: 'x' } }] }]],
		['a second label', [{ ...point('root'), attributes: [...point('root').attributes, ...point('root').attributes] }]],
		['a route that is not a route id', [point('/patients/4711?token=abc')]],
		['a route longer than 80 characters', [point(`routes/${'a'.repeat(81)}`)]],
		['a route with a control character', [point('routes/a\nb')]],
		['21 data points', Array.from({ length: 21 }, () => point('root'))],
		['a negative sum', [{ ...point('root'), sum: -1 }]],
		['a huge sum', [{ ...point('root'), sum: 1e12 }]],
		['an oversized bucket array', [{ ...point('root'), bucketCounts: Array.from({ length: 17 }, () => 0) }]],
		['a huge bucket count', [{ ...point('root'), count: 1e9 }]],
	])('refuses a metric with %s', async (_name, points) => {
		const rum = await start({ collector: 'http://collector.test:4318' });
		stop = rum.stop;
		const response = await rum.post('/v1/metrics', JSON.stringify(metricBody('teleward.web_vital.lcp', points)));
		expect(response.status).toBe(400);
		expect(rum.forwarded).toEqual([]);
	});

	it('refuses 21 metrics in one export', async () => {
		const rum = await start({ collector: 'http://collector.test:4318' });
		stop = rum.stop;
		const one = metricBody('teleward.web_vital.lcp').resourceMetrics[0]!.scopeMetrics[0]!.metrics[0];
		const body = { resourceMetrics: [{ scopeMetrics: [{ metrics: Array.from({ length: 21 }, () => one) }] }] };
		expect((await rum.post('/v1/metrics', JSON.stringify(body))).status).toBe(400);
	});

	it('folds route ids beyond the 64th distinct one into "other"', async () => {
		const rum = await start({ collector: 'http://collector.test:4318' });
		stop = rum.stop;
		for (let i = 0; i < 66; i++)
			await rum.post('/v1/metrics', JSON.stringify(metricBody('teleward.web_vital.lcp', [point(`routes/r${i}`)])));
		const routes = rum.forwarded.map(
			(call) =>
				JSON.parse(call.init.body as string).resourceMetrics[0].scopeMetrics[0].metrics[0].histogram.dataPoints[0]
					.attributes[0].value.stringValue as string,
		);
		expect(new Set(routes).size).toBe(65);
		expect(routes.slice(64)).toEqual(['other', 'other']);
		expect(routes[0]).toBe('routes/r0');
	});

	it('reads the collector answer to the end', async () => {
		let consumed = false;
		const body = new ReadableStream({
			pull(controller) {
				consumed = true;
				controller.close();
			},
		});
		const rum = await start({
			collector: 'http://collector.test:4318',
			fetch: (async () => new Response(body, { status: 200 })) as unknown as typeof fetch,
		});
		stop = rum.stop;
		expect((await rum.post('/v1/traces', JSON.stringify(trace))).status).toBe(204);
		expect(consumed).toBe(true);
	});

	it('shares one rate bucket behind a proxy when the api does not trust it (API_TRUST_PROXY=0)', async () => {
		const rum = await start({ collector: 'http://collector.test:4318', ratePerMinute: 2 });
		stop = rum.stop;
		const statuses: number[] = [];
		for (const ip of ['198.51.100.1', '198.51.100.2', '198.51.100.3'])
			statuses.push((await rum.post('/v1/traces', JSON.stringify(trace), fromClient(ip))).status);
		expect(statuses).toEqual([204, 204, 429]);
	});

	it('limits each client address on its own when the api trusts the proxy (API_TRUST_PROXY=1)', async () => {
		const rum = await start({ collector: 'http://collector.test:4318', ratePerMinute: 2, trustProxyHops: 1 });
		stop = rum.stop;
		const statuses: number[] = [];
		for (const ip of ['198.51.100.1', '198.51.100.1', '198.51.100.1', '198.51.100.2'])
			statuses.push((await rum.post('/v1/traces', JSON.stringify(trace), fromClient(ip))).status);
		expect(statuses).toEqual([204, 204, 429, 204]);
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
