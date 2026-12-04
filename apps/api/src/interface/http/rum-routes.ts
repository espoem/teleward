import * as z from 'zod/mini';
import express, { type Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { metrics } from '@opentelemetry/api';
import { sendProblem } from './problem.js';
import { hasExponentialHistogram, MetricsBody, prepareMetrics, prepareTraces, TracesBody } from './rum-schema.js';

// The browser's real-user telemetry (Web Vitals and traces) leaves through the api, on the page's own origin, so the
// collector stays private (docs/adr/0013). The endpoint is public: a signed-out page reports too. It therefore
// takes only what the browser exporters send (rum-schema.ts), bounded and rate limited, and forwards the whitelisted
// fields of it under a resource the server names (never the client's).

/** Largest accepted body. A batch of spans or one metrics export is a few kilobytes. */
export const MAX_BODY_BYTES = 64 * 1024;
/** Requests per client per minute. A site behind one NAT shares the bucket (docs/adr/0013). */
export const DEFAULT_RATE_PER_MINUTE = 600;
const LOG_INTERVAL_MS = 60_000;

export type RejectReason = 'content_type' | 'schema' | 'exponential_histogram' | 'timestamp' | 'spans_invalid';

/** `OTEL_EXPORTER_OTLP_ENDPOINT` as the collector base: the `/v1/traces` suffix the api's own exporter accepts is dropped. */
export function collectorBase(endpoint: string): URL {
	const url = z.parse(z.url({ protocol: /^https?$/ }), endpoint);
	return new URL(url.replace(/\/v1\/traces\/?$/, '').replace(/\/+$/, '') + '/');
}

export interface RumOptions {
	/** The collector's OTLP/HTTP base (`OTEL_EXPORTER_OTLP_ENDPOINT`). Unset: reports are accepted and dropped. */
	collectorEndpoint: string | undefined;
	/**
	 * Requests per client per minute. The client is `req.ip`: behind a load balancer the app's `trust proxy` setting
	 * (`API_TRUST_PROXY`) must name its hops.
	 */
	ratePerMinute?: number;
	/** Test seams. */
	fetch?: typeof fetch;
	timeoutMs?: number;
	now?: () => number;
}

/** `POST /v1/traces` and `POST /v1/metrics` below the mount path. */
export function createRumRouter(options: RumOptions): Router {
	const router = express.Router();
	const base = options.collectorEndpoint ? collectorBase(options.collectorEndpoint) : undefined;
	const send = options.fetch ?? fetch;
	const now = options.now ?? Date.now;
	const rejected = metrics
		.getMeter('teleward-api')
		.createCounter('teleward.rum.rejected', { description: 'RUM batches or spans the endpoint refused, by reason.' });
	// One log line per reason per minute, never the payload, so a bad client cannot flood the log (F6).
	const lastLogged = new Map<RejectReason, { at: number; suppressed: number }>();
	const reject = (reason: RejectReason, count = 1) => {
		rejected.add(count, { reason });
		const seen = lastLogged.get(reason);
		if (seen && now() - seen.at < LOG_INTERVAL_MS) {
			seen.suppressed += count;
			return;
		}
		console.warn('The RUM endpoint refused telemetry.', { reason, suppressed: seen?.suppressed ?? 0 });
		lastLogged.set(reason, { at: now(), suppressed: 0 });
	};

	router.use(
		rateLimit({
			windowMs: 60_000,
			limit: options.ratePerMinute ?? DEFAULT_RATE_PER_MINUTE,
			standardHeaders: 'draft-8',
			legacyHeaders: false,
			handler: (_req, res) => sendProblem(res, 429, 'Too many requests. Retry after the RateLimit reset time.'),
		}),
	);
	// Its own, smaller parser: the app-wide one is mounted after this router.
	router.use(express.json({ type: 'application/json', limit: MAX_BODY_BYTES }));

	const relay = async (path: 'v1/traces' | 'v1/metrics', body: object, res: express.Response) => {
		if (!base) return void res.status(204).end();
		try {
			// A fresh header set: no cookie, Authorization or forwarded address of the browser reaches the collector.
			const upstream = await send(new URL(path, base), {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body),
				redirect: 'error',
				signal: AbortSignal.timeout(options.timeoutMs ?? 3_000),
			});
			// Read (and drop) the answer so the connection returns to the pool at once.
			await upstream.arrayBuffer();
			if (!upstream.ok) throw new Error(`collector answered ${upstream.status}`);
			res.status(204).end();
		} catch (error) {
			console.error('The RUM endpoint could not reach the collector.', error instanceof Error ? error.name : 'unknown');
			sendProblem(res, 502, 'The telemetry collector is unavailable.');
		}
	};
	const refuse = (res: express.Response, reason: RejectReason) => {
		reject(reason);
		sendProblem(res, 400, 'Not an accepted telemetry payload.');
	};

	router.post('/v1/traces', async (req, res) => {
		if (!req.is('application/json')) {
			reject('content_type');
			return sendProblem(res, 415, 'Send application/json.');
		}
		const parsed = TracesBody.safeParse(req.body);
		if (!parsed.success) return refuse(res, 'schema');
		const prepared = prepareTraces(parsed.data, now());
		if (prepared.dropped > 0) {
			if (prepared.dropped > prepared.stale) reject('spans_invalid', prepared.dropped - prepared.stale);
			if (prepared.stale > 0) reject('timestamp', prepared.stale);
		}
		// A batch whose every span was bad is a bad request; one with survivors is answered like a good one.
		if (prepared.spans === 0 && prepared.dropped > 0) {
			return sendProblem(res, 400, 'Not an accepted telemetry payload.');
		}
		await relay('v1/traces', prepared.body, res);
	});

	router.post('/v1/metrics', async (req, res) => {
		if (!req.is('application/json')) {
			reject('content_type');
			return sendProblem(res, 415, 'Send application/json.');
		}
		const parsed = MetricsBody.safeParse(req.body);
		if (!parsed.success) return refuse(res, hasExponentialHistogram(req.body) ? 'exponential_histogram' : 'schema');
		const prepared = prepareMetrics(parsed.data, now());
		if (!prepared) return refuse(res, 'timestamp');
		await relay('v1/metrics', prepared, res);
	});
	return router;
}
