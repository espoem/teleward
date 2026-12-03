import express, { type Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import * as z from 'zod/mini';
import { SpanId, TraceId } from '@teleward/monitoring-protocol';
import { sendProblem } from './problem.js';

// The browser's real-user telemetry (Web Vitals and traces) leaves through the api, on the page's own origin, so the
// collector stays private (docs/adr/0013). The endpoint is public: a signed-out page reports too. It therefore
// takes only what the browser exporters send, bounded and rate limited, and forwards the whitelisted fields of it
// under a resource the server names (never the client's).

/** Largest accepted body. A batch of spans or one metrics export is a few kilobytes. */
export const MAX_BODY_BYTES = 64 * 1024;
const MAX_SPANS = 100;
const MAX_ATTRIBUTES = 32;
const MAX_POINTS = 20;
/** Distinct route ids kept as a metric label; later ones are reported as `other`, so the series count stays bounded. */
const MAX_ROUTES = 64;

/** The metric names the web app records (apps/web/app/telemetry/web-vitals.ts); the Playwright telemetry spec keeps the two in step. */
export const WEB_VITAL_METRICS = [
	'teleward.web_vital.lcp',
	'teleward.web_vital.inp',
	'teleward.web_vital.cls',
	'teleward.web_vital.ttfb',
	'teleward.web_vital.fcp',
] as const;

/** The one resource identity browser telemetry may carry. The client's own resource is never forwarded. */
export const RUM_SERVICE_NAME = 'teleward-web';
/** The one metric label. The web app sets a React Router route id: `root` or `routes/<file path>`. */
export const ROUTE_ATTRIBUTE = 'teleward.route';
const ROUTE_ID = /^(?:root|routes\/[A-Za-z0-9_.$/-]{1,80})$/;

// Every schema below is a whitelist: `z.object` drops the keys it does not name, so the body forwarded to the
// collector holds only what is declared here, whatever the client sent.
const text = (max: number) => z.string().check(z.maxLength(max), z.regex(/^[^\p{Cc}]*$/u));
const nanos = z.string().check(z.regex(/^[0-9]{1,20}$/));
const smallCount = z.union([z.string().check(z.regex(/^[0-9]{1,4}$/)), z.int().check(z.minimum(0), z.maximum(9999))]);
const attributeKey = z.string().check(z.regex(/^[a-z][A-Za-z0-9_.-]{0,63}$/));
const value = z.object({
	stringValue: z.optional(text(512)),
	intValue: z.optional(z.union([z.string().check(z.regex(/^-?[0-9]{1,19}$/)), z.int()])),
	doubleValue: z.optional(z.number()),
	boolValue: z.optional(z.boolean()),
});
const attributes = z.optional(z.array(z.object({ key: attributeKey, value })).check(z.maxLength(MAX_ATTRIBUTES)));

const Span = z.object({
	traceId: TraceId,
	spanId: SpanId,
	parentSpanId: z.optional(z.union([z.literal(''), SpanId])),
	name: text(256),
	kind: z.optional(z.int().check(z.minimum(0), z.maximum(5))),
	startTimeUnixNano: z.optional(nanos),
	endTimeUnixNano: z.optional(nanos),
	attributes,
	events: z.optional(
		z.array(z.object({ name: text(128), timeUnixNano: z.optional(nanos), attributes })).check(z.maxLength(16)),
	),
	status: z.optional(
		z.object({ code: z.optional(z.int().check(z.minimum(0), z.maximum(2))), message: z.optional(text(128)) }),
	),
});

const TracesBody = z.strictObject({
	resourceSpans: z
		.array(
			z.object({
				scopeSpans: z
					.array(
						z.object({
							scope: z.optional(z.object({ name: text(64), version: z.optional(text(32)) })),
							spans: z.array(Span).check(z.maxLength(MAX_SPANS)),
						}),
					)
					.check(z.maxLength(4)),
			}),
		)
		.check(z.maxLength(4)),
});

const routeAttribute = z
	.array(
		z.object({
			key: z.literal(ROUTE_ATTRIBUTE),
			value: z.object({ stringValue: z.string().check(z.regex(ROUTE_ID)) }),
		}),
	)
	.check(z.maxLength(1));

const Point = z.object({
	startTimeUnixNano: z.optional(nanos),
	timeUnixNano: nanos,
	count: smallCount,
	sum: z.optional(z.number().check(z.minimum(0), z.maximum(10_000_000))),
	min: z.optional(z.number().check(z.minimum(0), z.maximum(10_000_000))),
	max: z.optional(z.number().check(z.minimum(0), z.maximum(10_000_000))),
	bucketCounts: z.array(smallCount).check(z.maxLength(16)),
	explicitBounds: z.array(z.number().check(z.minimum(0), z.maximum(10_000_000))).check(z.maxLength(15)),
	attributes: z.optional(routeAttribute),
});

const MetricsBody = z.strictObject({
	resourceMetrics: z
		.array(
			z.object({
				scopeMetrics: z
					.array(
						z.object({
							scope: z.optional(z.object({ name: text(64), version: z.optional(text(32)) })),
							metrics: z
								.array(
									z.object({
										name: z.enum(WEB_VITAL_METRICS),
										unit: z.optional(text(8)),
										histogram: z.object({
											aggregationTemporality: z.int().check(z.minimum(1), z.maximum(2)),
											dataPoints: z.array(Point).check(z.maxLength(MAX_POINTS)),
										}),
									}),
								)
								.check(z.maxLength(MAX_POINTS)),
						}),
					)
					.check(z.maxLength(4)),
			}),
		)
		.check(z.maxLength(4)),
});

const RESOURCE = { attributes: [{ key: 'service.name', value: { stringValue: RUM_SERVICE_NAME } }] };

/** Replaces the resource of every entry with the one the server names. */
const serverResource = <E extends object>(entries: E[]) => entries.map((entry) => ({ ...entry, resource: RESOURCE }));

type MetricsPayload = z.infer<typeof MetricsBody>;

/** Maps every route label beyond the first `MAX_ROUTES` distinct ones to `other`. */
function boundRoutes(known: Set<string>, body: MetricsPayload): MetricsPayload {
	const bound = (route: string) => {
		if (known.has(route)) return route;
		if (known.size >= MAX_ROUTES) return 'other';
		known.add(route);
		return route;
	};
	return {
		resourceMetrics: body.resourceMetrics.map((resource) => ({
			scopeMetrics: resource.scopeMetrics.map((scope) => ({
				...scope,
				metrics: scope.metrics.map((metric) => ({
					...metric,
					histogram: {
						...metric.histogram,
						dataPoints: metric.histogram.dataPoints.map((point) => ({
							...point,
							attributes: point.attributes?.map((attribute) => ({
								key: attribute.key,
								value: { stringValue: bound(attribute.value.stringValue) },
							})),
						})),
					},
				})),
			})),
		})),
	};
}

/** `OTEL_EXPORTER_OTLP_ENDPOINT` as the collector base: the `/v1/traces` suffix the api's own exporter accepts is dropped. */
export function collectorBase(endpoint: string): URL {
	const url = z.parse(z.url({ protocol: /^https?$/ }), endpoint);
	return new URL(url.replace(/\/v1\/traces\/?$/, '').replace(/\/+$/, '') + '/');
}

export interface RumOptions {
	/** The collector's OTLP/HTTP base (`OTEL_EXPORTER_OTLP_ENDPOINT`). Unset: reports are accepted and dropped. */
	collectorEndpoint: string | undefined;
	/** Requests per client per minute. The client is `req.ip`: behind a load balancer the app's `trust proxy` setting (`API_TRUST_PROXY`) must name its hops. */
	ratePerMinute?: number;
	/** Test seam. */
	fetch?: typeof fetch;
	timeoutMs?: number;
}

/** `POST /v1/traces` and `POST /v1/metrics` below the mount path. */
export function createRumRouter(options: RumOptions): Router {
	const router = express.Router();
	const base = options.collectorEndpoint ? collectorBase(options.collectorEndpoint) : undefined;
	const send = options.fetch ?? fetch;
	const knownRoutes = new Set<string>();

	router.use(
		rateLimit({
			windowMs: 60_000,
			limit: options.ratePerMinute ?? 120,
			standardHeaders: 'draft-8',
			legacyHeaders: false,
			handler: (_req, res) => sendProblem(res, 429, 'Too many requests. Retry after the RateLimit reset time.'),
		}),
	);
	// Its own, smaller parser: the app-wide one is mounted after this router.
	router.use(express.json({ type: 'application/json', limit: MAX_BODY_BYTES }));

	const forward = <T>(path: 'v1/traces' | 'v1/metrics', schema: z.ZodMiniType<T>, prepare: (body: T) => object) =>
		router.post(`/${path}`, async (req, res) => {
			if (!req.is('application/json')) return sendProblem(res, 415, 'Send application/json.');
			const parsed = schema.safeParse(req.body);
			if (!parsed.success) return sendProblem(res, 400, 'Not an accepted telemetry payload.');
			if (!base) return void res.status(204).end();
			try {
				// A fresh header set: no cookie, Authorization or forwarded address of the browser reaches the collector.
				const upstream = await send(new URL(path, base), {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(prepare(parsed.data)),
					redirect: 'error',
					signal: AbortSignal.timeout(options.timeoutMs ?? 3_000),
				});
				// Read (and drop) the answer so the connection returns to the pool at once.
				await upstream.arrayBuffer();
				if (!upstream.ok) throw new Error(`collector answered ${upstream.status}`);
				res.status(204).end();
			} catch (error) {
				console.error(
					'The RUM endpoint could not reach the collector.',
					error instanceof Error ? error.name : 'unknown',
				);
				sendProblem(res, 502, 'The telemetry collector is unavailable.');
			}
		});
	forward('v1/traces', TracesBody, (body) => ({ resourceSpans: serverResource(body.resourceSpans) }));
	forward('v1/metrics', MetricsBody, (body) => ({
		resourceMetrics: serverResource(boundRoutes(knownRoutes, body).resourceMetrics),
	}));
	return router;
}
