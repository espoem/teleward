import express, { type Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import * as z from 'zod/mini';
import { sendProblem } from './problem.js';

// The browser's real-user telemetry (Web Vitals and traces) leaves through the api, on the page's own origin, so the
// collector stays private (docs/adr/0013). The endpoint is public: a signed-out page reports too. It therefore
// takes only what the browser exporters send, bounded, rate limited, and forwards a body it rebuilt itself.

/** Largest accepted body. A batch of spans or one metrics export is a few kilobytes. */
export const MAX_BODY_BYTES = 64 * 1024;
const MAX_ITEMS = 200;

/** The metric names the web app records (apps/web/app/telemetry/web-vitals.ts); a test keeps the two in step. */
export const WEB_VITAL_METRICS = [
	'teleward.web_vital.lcp',
	'teleward.web_vital.inp',
	'teleward.web_vital.cls',
	'teleward.web_vital.ttfb',
	'teleward.web_vital.fcp',
] as const;

const hex = (length: number) => z.string().check(z.regex(new RegExp(`^[0-9a-f]{${length}}$`)));
const attributes = z.optional(
	z.array(z.looseObject({ key: z.string().check(z.maxLength(128)) })).check(z.maxLength(64)),
);

const Span = z.looseObject({
	traceId: hex(32),
	spanId: hex(16),
	name: z.string().check(z.maxLength(256)),
	attributes,
});

const TracesBody = z.strictObject({
	resourceSpans: z
		.array(
			z.looseObject({
				resource: z.optional(z.looseObject({ attributes })),
				scopeSpans: z
					.array(z.looseObject({ spans: z.array(Span).check(z.maxLength(MAX_ITEMS)) }))
					.check(z.maxLength(8)),
			}),
		)
		.check(z.maxLength(8)),
});

const MetricsBody = z.strictObject({
	resourceMetrics: z
		.array(
			z.looseObject({
				resource: z.optional(z.looseObject({ attributes })),
				scopeMetrics: z
					.array(
						z.looseObject({
							metrics: z.array(z.looseObject({ name: z.enum(WEB_VITAL_METRICS) })).check(z.maxLength(MAX_ITEMS)),
						}),
					)
					.check(z.maxLength(8)),
			}),
		)
		.check(z.maxLength(8)),
});

/** `OTEL_EXPORTER_OTLP_ENDPOINT` as the collector base: the `/v1/traces` suffix the api's own exporter accepts is dropped. */
export function collectorBase(endpoint: string): URL {
	const url = z.parse(z.url({ protocol: /^https?$/ }), endpoint);
	return new URL(url.replace(/\/v1\/traces\/?$/, '').replace(/\/+$/, '') + '/');
}

export interface RumOptions {
	/** The collector's OTLP/HTTP base (`OTEL_EXPORTER_OTLP_ENDPOINT`). Unset: reports are accepted and dropped. */
	collectorEndpoint: string | undefined;
	/** Requests per client per minute. */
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

	const forward = (path: 'v1/traces' | 'v1/metrics', schema: typeof TracesBody | typeof MetricsBody) =>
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
					body: JSON.stringify(parsed.data),
					redirect: 'error',
					signal: AbortSignal.timeout(options.timeoutMs ?? 3_000),
				});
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
	forward('v1/traces', TracesBody);
	forward('v1/metrics', MetricsBody);
	return router;
}
