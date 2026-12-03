import express from 'express';
import type { AddressInfo } from 'node:net';
import { createServer, type Server } from 'node:http';
import { metrics, type Attributes } from '@opentelemetry/api';
import { ROUTE_ATTRIBUTE, WEB_VITAL_BOUNDARIES, WEB_VITAL_INSTRUMENTS } from '@teleward/monitoring-protocol';
import { collectorBase, createRumRouter, MAX_BODY_BYTES } from './rum-routes.js';
import { RUM_SERVICE_NAME, scrubUrl } from './rum-schema.js';

const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
const nanosAt = (ms: number) => String(BigInt(ms) * 1_000_000n);
const HOUR = 3_600_000;

const span = (fields: Record<string, unknown> = {}) => ({
	traceId: 'a'.repeat(32),
	spanId: 'b'.repeat(16),
	name: 'click',
	startTimeUnixNano: nanosAt(NOW - 10),
	endTimeUnixNano: nanosAt(NOW),
	...fields,
});
const spanBody = (...spans: Record<string, unknown>[]) => ({ resourceSpans: [{ scopeSpans: [{ spans }] }] });
const trace = spanBody(span());

const view = (name: keyof typeof WEB_VITAL_BOUNDARIES) => [...WEB_VITAL_BOUNDARIES[name]];
const point = (route: string, name: keyof typeof WEB_VITAL_BOUNDARIES = 'teleward.web_vital.lcp') => ({
	startTimeUnixNano: nanosAt(NOW - 30_000),
	timeUnixNano: nanosAt(NOW),
	count: 1,
	sum: 3100.5,
	bucketCounts: [...view(name).map((_, i) => (i === 6 ? 1 : 0)), 0],
	explicitBounds: view(name),
	attributes: [{ key: ROUTE_ATTRIBUTE, value: { stringValue: route } }],
});
const metricBody = (
	name: keyof typeof WEB_VITAL_BOUNDARIES = 'teleward.web_vital.lcp',
	points: object[] = [point('routes/directory/index', name)],
) => ({
	resourceMetrics: [
		{
			scopeMetrics: [{ metrics: [{ name, unit: 'ms', histogram: { aggregationTemporality: 1, dataPoints: points } }] }],
		},
	],
});
const lcp = (patch: Record<string, unknown>) => metricBody('teleward.web_vital.lcp', [{ ...point('root'), ...patch }]);
const serverResource = { attributes: [{ key: 'service.name', value: { stringValue: RUM_SERVICE_NAME } }] };
const fromClient = (ip: string) => ({ 'content-type': 'application/json', 'x-forwarded-for': ip });

interface Forwarded {
	url: string;
	init: RequestInit;
}

async function start(
	options: {
		collector?: string;
		fetch?: typeof fetch;
		ratePerMinute?: number;
		trustProxyHops?: number;
		now?: () => number;
	} = {},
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
			now: options.now ?? (() => NOW),
		}),
	);
	const server: Server = createServer(app);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	return {
		forwarded,
		sent: () => forwarded.map((call) => JSON.parse(call.init.body as string)),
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
		vi.restoreAllMocks();
	});
	const open = async (options: Parameters<typeof start>[0] = { collector: 'http://collector.test:4318' }) => {
		const rum = await start(options);
		stop = rum.stop;
		return rum;
	};

	it('forwards a trace with a content type and nothing else of the request, under the server resource', async () => {
		const rum = await open();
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
		expect(rum.sent()[0].resourceSpans[0].resource).toEqual(serverResource);
		expect(rum.sent()[0].resourceSpans[0].scopeSpans[0].spans[0]).toMatchObject({ name: 'click' });
		expect(call!.init.redirect).toBe('error');
	});

	it.each(WEB_VITAL_INSTRUMENTS)('forwards the %s histogram', async (name) => {
		const rum = await open({ collector: 'http://collector.test:4318/' });
		expect((await rum.post('/v1/metrics', JSON.stringify(metricBody(name)))).status).toBe(204);
		expect(rum.forwarded.map((call) => call.url)).toEqual(['http://collector.test:4318/v1/metrics']);
	});

	it('accepts and drops a report when no collector is configured', async () => {
		const rum = await open({});
		expect((await rum.post('/v1/traces', JSON.stringify(trace))).status).toBe(204);
		expect(rum.forwarded).toEqual([]);
	});

	describe('the whitelist (M1)', () => {
		it('forwards nothing the schema does not name, and names the resource itself', async () => {
			const rum = await open();
			const hostile = {
				resourceSpans: [
					{
						evilResource: 1,
						resource: { attributes: [{ key: 'service.name', value: { stringValue: 'teleward-api' } }], evil: 1 },
						scopeSpans: [
							{
								evilScope: 1,
								spans: [
									span({
										evilSpan: 'EXTRA',
										attributes: [{ key: 'ok.key', value: { stringValue: 'v', evilValue: 1 }, evilAttribute: 1 }],
									}),
								],
							},
						],
					},
				],
			};
			expect((await rum.post('/v1/traces', JSON.stringify(hostile))).status).toBe(204);
			const sent = rum.forwarded[0]!.init.body as string;
			expect(sent).not.toMatch(/evil|EXTRA|teleward-api/i);
			expect(rum.sent()[0].resourceSpans[0].resource).toEqual(serverResource);
		});

		it('forwards the metric whitelist only, whatever the client adds', async () => {
			const rum = await open();
			const hostile = metricBody('teleward.web_vital.lcp', [{ ...point('root'), evilPoint: 1 }]);
			const [resource] = hostile.resourceMetrics;
			const hostileBody = {
				resourceMetrics: [
					{
						...resource,
						evil: 1,
						resource: { attributes: [{ key: 'service.name', value: { stringValue: 'teleward-api' } }] },
					},
				],
			};
			expect((await rum.post('/v1/metrics', JSON.stringify(hostileBody))).status).toBe(204);
			expect(rum.forwarded[0]!.init.body as string).not.toMatch(/evil|teleward-api/);
			expect(rum.sent()[0].resourceMetrics[0].resource).toEqual(serverResource);
		});

		it.each([
			['an unknown top-level key on traces', '/v1/traces', { ...trace, evilTop: 1 }],
			['5 resource entries', '/v1/traces', { resourceSpans: Array.from({ length: 5 }, () => trace.resourceSpans[0]) }],
			['101 spans in one scope', '/v1/traces', spanBody(...Array.from({ length: 101 }, () => span()))],
			[
				'an unknown metric name',
				'/v1/metrics',
				{
					...metricBody(),
					resourceMetrics: [
						{
							scopeMetrics: [
								{ metrics: [{ name: 'teleward.other', histogram: { aggregationTemporality: 1, dataPoints: [] } }] },
							],
						},
					],
				},
			],
			['an unknown top-level key on metrics', '/v1/metrics', { ...metricBody(), evilTop: 1 }],
			[
				'21 metrics in one export',
				'/v1/metrics',
				{
					resourceMetrics: [
						{
							scopeMetrics: [
								{
									metrics: Array.from(
										{ length: 21 },
										() => metricBody().resourceMetrics[0]!.scopeMetrics[0]!.metrics[0],
									),
								},
							],
						},
					],
				},
			],
			[
				'21 data points',
				'/v1/metrics',
				metricBody(
					'teleward.web_vital.lcp',
					Array.from({ length: 21 }, () => point('root')),
				),
			],
			[
				'a second label',
				'/v1/metrics',
				metricBody('teleward.web_vital.lcp', [
					{ ...point('root'), attributes: [...point('root').attributes, ...point('root').attributes] },
				]),
			],
			[
				'an unknown label key',
				'/v1/metrics',
				metricBody('teleward.web_vital.lcp', [
					{ ...point('root'), attributes: [{ key: 'user.id', value: { stringValue: 'x' } }] },
				]),
			],
			['a negative sum', '/v1/metrics', metricBody('teleward.web_vital.lcp', [{ ...point('root'), sum: -1 }])],
			['a huge sum', '/v1/metrics', metricBody('teleward.web_vital.lcp', [{ ...point('root'), sum: 1e12 }])],
			[
				'a cumulative temporality',
				'/v1/metrics',
				(() => {
					const b = metricBody();
					b.resourceMetrics[0]!.scopeMetrics[0]!.metrics[0]!.histogram.aggregationTemporality = 2;
					return b;
				})(),
			],
		])('refuses %s', async (_name, path, body) => {
			const rum = await open();
			expect((await rum.post(path, JSON.stringify(body))).status).toBe(400);
			expect(rum.forwarded).toEqual([]);
		});
	});

	describe('the route label (F1)', () => {
		it('keeps a known route id and reports every other value as "other", with no state between requests', async () => {
			const rum = await open();
			const routes = ['routes/home', ...Array.from({ length: 100 }, (_, i) => `routes/atk${i}`), 'routes/home'];
			for (const route of routes) {
				await rum.post('/v1/metrics', JSON.stringify(metricBody('teleward.web_vital.lcp', [point(route)])));
			}
			const labels = rum
				.sent()
				.map(
					(body) =>
						body.resourceMetrics[0].scopeMetrics[0].metrics[0].histogram.dataPoints[0].attributes[0].value.stringValue,
				);
			expect(labels[0]).toBe('routes/home');
			expect(labels.at(-1)).toBe('routes/home');
			expect(new Set(labels)).toEqual(new Set(['routes/home', 'other']));
		});

		it.each(['/patients/4711?token=abc', `routes/${'a'.repeat(100)}`, 'ROUTES/home', 'constructor'])(
			'maps %j to other',
			async (route) => {
				const rum = await open();
				const body = metricBody('teleward.web_vital.lcp', [point(route)]);
				expect((await rum.post('/v1/metrics', JSON.stringify(body))).status).toBe(204);
				const [sent] = rum.sent();
				expect(
					sent.resourceMetrics[0].scopeMetrics[0].metrics[0].histogram.dataPoints[0].attributes[0].value.stringValue,
				).toBe('other');
			},
		);

		it('refuses a route with a control character', async () => {
			const rum = await open();
			const body = metricBody('teleward.web_vital.lcp', [point('routes/a\nb')]);
			expect((await rum.post('/v1/metrics', JSON.stringify(body))).status).toBe(400);
		});
	});

	describe('the histogram shape (F2)', () => {
		it.each([
			['random bounds', lcp({ explicitBounds: [0.4538, 1.8994], bucketCounts: [0, 1, 0] })],
			[
				'the bounds of another instrument',
				lcp({
					explicitBounds: view('teleward.web_vital.inp'),
					bucketCounts: [...view('teleward.web_vital.inp').map(() => 0), 1],
				}),
			],
			[
				'one bound too many',
				lcp({
					explicitBounds: [...view('teleward.web_vital.lcp'), 20_000],
					bucketCounts: Array.from({ length: 12 }, (_, i) => (i === 6 ? 1 : 0)),
				}),
			],
			['unsorted bounds', lcp({ explicitBounds: view('teleward.web_vital.lcp').toReversed() })],
			['too few bucket counts', lcp({ bucketCounts: [1] })],
			['too many bucket counts', lcp({ bucketCounts: Array.from({ length: 12 }, (_, i) => (i === 6 ? 1 : 0)) })],
			['bucket counts that do not add up to count', lcp({ count: 5 })],
			['an empty bounds list', lcp({ explicitBounds: [], bucketCounts: [1] })],
		])('refuses %s', async (_name, body) => {
			const rum = await open();
			expect((await rum.post('/v1/metrics', JSON.stringify(body))).status).toBe(400);
			expect(rum.forwarded).toEqual([]);
		});
	});

	describe('the spans (M1, m4, F6, F10)', () => {
		it.each([
			['an all-zero trace id', { traceId: '0'.repeat(32) }],
			['an all-zero span id', { spanId: '0'.repeat(16) }],
			['an all-zero parent span id', { parentSpanId: '0'.repeat(16) }],
			['an upper-case trace id', { traceId: 'A'.repeat(32) }],
			['a trace id with a trailing newline', { traceId: `${'a'.repeat(32)}\n` }],
			['a trace id of the wrong length', { traceId: 'a' }],
			['a control character in the name', { name: 'a\u0001b' }],
			['a C1 control character in the name', { name: 'a\u0085b' }],
			['a bidi override in the name', { name: 'a\u202Eb' }],
			['a zero-width space in the name', { name: 'a\u200Bb' }],
			['a line separator in the name', { name: 'a\u2028b' }],
			['a paragraph separator in the name', { name: 'a\u2029b' }],
			['a name over 256 characters', { name: 'x'.repeat(257) }],
			['a non-numeric start time', { startTimeUnixNano: 'xxxxxxxxxx' }],
		])('answers 400 and forwards nothing when the only span has %s', async (_name, fields) => {
			const rum = await open();
			expect((await rum.post('/v1/traces', JSON.stringify(spanBody(span(fields))))).status).toBe(400);
			expect(rum.forwarded).toEqual([]);
		});

		it('keeps the good spans of a batch and drops the bad one', async () => {
			const rum = await open();
			const batch = spanBody(span({ name: 'good' }), span({ name: 'bad\u0001' }), span({ spanId: '0'.repeat(16) }));
			expect((await rum.post('/v1/traces', JSON.stringify(batch))).status).toBe(204);
			expect(rum.sent()[0].resourceSpans[0].scopeSpans[0].spans.map((s: { name: string }) => s.name)).toEqual(['good']);
		});

		it('drops an attribute it does not accept instead of the batch (F6)', async () => {
			const rum = await open();
			const attributes = [
				{ key: 'ok.key', value: { stringValue: 'v' } },
				{ key: 'Upper', value: { stringValue: 'v' } },
				{ key: 'long.value', value: { stringValue: 'x'.repeat(513) } },
				{ key: 'newline', value: { stringValue: 'a\nb' } },
				{ key: 'exception.stacktrace', value: { stringValue: 'line\nline' } },
			];
			const body = spanBody(
				span({
					attributes,
					kind: 9,
					status: { code: 2, message: 'm'.repeat(200) },
					events: [{ name: 'exception', attributes }, { name: 'bad\u0001' }],
				}),
			);
			expect((await rum.post('/v1/traces', JSON.stringify(body))).status).toBe(204);
			const [sent] = rum.sent()[0].resourceSpans[0].scopeSpans[0].spans;
			expect(sent.attributes).toEqual([{ key: 'ok.key', value: { stringValue: 'v' } }]);
			expect(sent.events).toEqual([
				{ name: 'exception', attributes: [{ key: 'ok.key', value: { stringValue: 'v' } }] },
			]);
			expect(sent.kind).toBeUndefined();
			expect(sent.status).toBeUndefined();
		});

		it('refuses more than 32 attributes on one span', async () => {
			const rum = await open();
			const attributes = Array.from({ length: 33 }, (_, i) => ({ key: `k${i}`, value: {} }));
			expect((await rum.post('/v1/traces', JSON.stringify(spanBody(span({ attributes }))))).status).toBe(400);
		});
	});

	describe('timestamps (F9)', () => {
		it.each([
			['a start time of 0', { startTimeUnixNano: '0' }],
			['a start time in the year 5138', { startTimeUnixNano: '99999999999999999999' }],
			['an end time 2 hours ahead', { endTimeUnixNano: nanosAt(NOW + 2 * HOUR) }],
			['an end time 2 hours back', { endTimeUnixNano: nanosAt(NOW - 2 * HOUR) }],
		])('drops a span with %s', async (_name, fields) => {
			const rum = await open();
			expect((await rum.post('/v1/traces', JSON.stringify(spanBody(span(fields))))).status).toBe(400);
			expect(rum.forwarded).toEqual([]);
		});

		it('keeps a span 59 minutes off the server clock', async () => {
			const rum = await open();
			const body = spanBody(
				span({ startTimeUnixNano: nanosAt(NOW - 59 * 60_000), endTimeUnixNano: nanosAt(NOW + 59 * 60_000) }),
			);
			expect((await rum.post('/v1/traces', JSON.stringify(body))).status).toBe(204);
		});

		it.each([
			['a point at time 0', { timeUnixNano: '0' }],
			['a point 2 hours ahead', { timeUnixNano: nanosAt(NOW + 2 * HOUR) }],
			['a start time 2 hours back', { startTimeUnixNano: nanosAt(NOW - 2 * HOUR) }],
		])('refuses %s', async (_name, fields) => {
			const rum = await open();
			const body = metricBody('teleward.web_vital.lcp', [{ ...point('root'), ...fields }]);
			expect((await rum.post('/v1/metrics', JSON.stringify(body))).status).toBe(400);
			expect(rum.forwarded).toEqual([]);
		});
	});

	describe('request framing', () => {
		it.each([
			['text/plain', 'text/plain', JSON.stringify(trace), 415],
			['no body', 'application/json', '', 400],
			['an array', 'application/json', '[]', 400],
			['a body over the limit', 'application/json', JSON.stringify({ ...trace, pad: 'x'.repeat(MAX_BODY_BYTES) }), 413],
		])('refuses %s', async (_name, contentType, body, status) => {
			const rum = await open();
			expect((await rum.post('/v1/traces', body, { 'content-type': contentType })).status).toBe(status);
			expect(rum.forwarded).toEqual([]);
		});
	});

	describe('the collector', () => {
		it('answers a fixed problem when it fails, without its error text', async () => {
			const rum = await open({
				collector: 'http://collector.test:4318',
				fetch: (async () => {
					throw new Error('connect ECONNREFUSED 10.0.0.7:4318');
				}) as unknown as typeof fetch,
			});
			vi.spyOn(console, 'error').mockImplementation(() => undefined);
			const response = await rum.post('/v1/traces', JSON.stringify(trace));
			expect(response.status).toBe(502);
			const text = await response.text();
			expect(text).not.toMatch(/ECONNREFUSED|10\.0\.0\.7/);
			expect(JSON.parse(text)).toMatchObject({ status: 502, title: 'Bad Gateway' });
		});

		it('answers 502 when it answers an error status', async () => {
			const rum = await open({
				collector: 'http://collector.test:4318',
				fetch: (async () => new Response('x', { status: 500 })) as unknown as typeof fetch,
			});
			vi.spyOn(console, 'error').mockImplementation(() => undefined);
			expect((await rum.post('/v1/traces', JSON.stringify(trace))).status).toBe(502);
		});

		it('reads its answer to the end', async () => {
			let consumed = false;
			const body = new ReadableStream({
				pull(controller) {
					consumed = true;
					controller.close();
				},
			});
			const rum = await open({
				collector: 'http://collector.test:4318',
				fetch: (async () => new Response(body, { status: 200 })) as unknown as typeof fetch,
			});
			expect((await rum.post('/v1/traces', JSON.stringify(trace))).status).toBe(204);
			expect(consumed).toBe(true);
		});
	});

	describe('the rate limit (m8, F7)', () => {
		it('limits the rate per client', async () => {
			const rum = await open({ collector: 'http://collector.test:4318', ratePerMinute: 3 });
			const statuses: number[] = [];
			for (let i = 0; i < 5; i++) statuses.push((await rum.post('/v1/traces', JSON.stringify(trace))).status);
			expect(statuses).toEqual([204, 204, 204, 429, 429]);
		});

		it('shares one bucket behind a proxy the api does not trust (API_TRUST_PROXY=0)', async () => {
			const rum = await open({ collector: 'http://collector.test:4318', ratePerMinute: 2 });
			const statuses: number[] = [];
			for (const ip of ['198.51.100.1', '198.51.100.2', '198.51.100.3']) {
				statuses.push((await rum.post('/v1/traces', JSON.stringify(trace), fromClient(ip))).status);
			}
			expect(statuses).toEqual([204, 204, 429]);
		});

		it('limits each client address on its own when the api trusts the proxy (API_TRUST_PROXY=1)', async () => {
			const rum = await open({ collector: 'http://collector.test:4318', ratePerMinute: 2, trustProxyHops: 1 });
			const statuses: number[] = [];
			for (const ip of ['198.51.100.1', '198.51.100.1', '198.51.100.1', '198.51.100.2']) {
				statuses.push((await rum.post('/v1/traces', JSON.stringify(trace), fromClient(ip))).status);
			}
			expect(statuses).toEqual([204, 204, 429, 204]);
		});
	});

	describe('rejections are counted and logged (F6)', () => {
		const counted: { value: number; attributes: Attributes | undefined }[] = [];
		beforeEach(() => {
			counted.length = 0;
			metrics.setGlobalMeterProvider({
				getMeter: () => ({
					createCounter: () => ({
						add: (value: number, attributes?: Attributes) => counted.push({ value, attributes }),
					}),
				}),
			} as unknown as Parameters<typeof metrics.setGlobalMeterProvider>[0]);
		});
		afterEach(() => metrics.disable());

		it('counts each reason in teleward.rum.rejected and logs one line a minute, never the payload', async () => {
			let clock = NOW;
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
			const rum = await open({ collector: 'http://collector.test:4318', now: () => clock });
			const secret = 'patient-4711-secret';
			const bad = JSON.stringify({ ...trace, [secret]: 1 });
			for (let i = 0; i < 3; i++) await rum.post('/v1/traces', bad);
			await rum.post('/v1/traces', JSON.stringify(trace), { 'content-type': 'text/plain' });
			expect(counted.filter((c) => c.attributes?.reason === 'schema')).toHaveLength(3);
			expect(counted.some((c) => c.attributes?.reason === 'content_type')).toBe(true);
			expect(warn.mock.calls.filter(([, fields]) => (fields as { reason: string }).reason === 'schema')).toHaveLength(
				1,
			);
			expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
			clock += 61_000;
			await rum.post('/v1/traces', bad);
			const lines = warn.mock.calls.filter(([, fields]) => (fields as { reason: string }).reason === 'schema');
			expect(lines).toHaveLength(2);
			expect(lines[1]![1]).toMatchObject({ suppressed: 2 });
		});

		it('names an exponential histogram as its own reason and answers 400', async () => {
			vi.spyOn(console, 'warn').mockImplementation(() => undefined);
			const rum = await open();
			const body = {
				resourceMetrics: [
					{ scopeMetrics: [{ metrics: [{ name: 'teleward.web_vital.lcp', exponentialHistogram: {} }] }] },
				],
			};
			expect((await rum.post('/v1/metrics', JSON.stringify(body))).status).toBe(400);
			expect(counted).toEqual([{ value: 1, attributes: { reason: 'exponential_histogram' } }]);
		});

		it('counts dropped spans and stale spans apart', async () => {
			vi.spyOn(console, 'warn').mockImplementation(() => undefined);
			const rum = await open();
			const body = spanBody(span(), span({ name: 'bad\u0001' }), span({ startTimeUnixNano: '0' }));
			expect((await rum.post('/v1/traces', JSON.stringify(body))).status).toBe(204);
			expect(counted).toEqual([
				{ value: 1, attributes: { reason: 'spans_invalid' } },
				{ value: 1, attributes: { reason: 'timestamp' } },
			]);
		});
	});
});

describe('scrubUrl (F8)', () => {
	it.each([
		['http://localhost:3000/appointments/4711/slots?token=abc#x', 'http://localhost:3000/appointments/:id/slots'],
		['/stations/0198b9a0-0000-7000-8000-000000000001/stream', '/stations/:id/stream'],
		['https://api.test/graphql?operationName=x', 'https://api.test/graphql'],
		['https://api.test/fhir/Patient/abcdefghijklmnopqrstuvwxyz0123', 'https://api.test/fhir/Patient/:id'],
		['https://user:pass@api.test/en/directory', 'https://api.test/en/directory'],
	])('turns %s into %s', (given, expected) => expect(scrubUrl(given)).toBe(expected));

	it.each(['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd'])('drops %s', (given) => {
		expect(scrubUrl(given)).toBeUndefined();
	});

	it('scrubs http.url on the way out and drops one it cannot read', async () => {
		const rum = await start({ collector: 'http://collector.test:4318', now: () => NOW });
		try {
			const body = spanBody(
				span({
					attributes: [
						{ key: 'http.url', value: { stringValue: 'http://localhost:3000/appointments/4711?code=secret' } },
						{ key: 'url.full', value: { stringValue: 'javascript:alert(1)' } },
					],
				}),
			);
			expect((await rum.post('/v1/traces', JSON.stringify(body))).status).toBe(204);
			const [sent] = rum.sent()[0].resourceSpans[0].scopeSpans[0].spans;
			expect(sent.attributes).toEqual([
				{ key: 'http.url', value: { stringValue: 'http://localhost:3000/appointments/:id' } },
			]);
			expect(rum.forwarded[0]!.init.body as string).not.toContain('secret');
		} finally {
			await rum.stop();
		}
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
