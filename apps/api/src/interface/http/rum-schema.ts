import * as z from 'zod/mini';
import {
	ROUTE_ATTRIBUTE,
	routeLabel,
	SpanId,
	TraceId,
	WEB_VITAL_BOUNDARIES,
	WEB_VITAL_INSTRUMENTS,
} from '@teleward/monitoring-protocol';

// What the RUM endpoint accepts from the browser (docs/adr/0013). Every schema here is a whitelist: `z.object` drops
// the keys it does not name, so what is forwarded to the collector holds only what is declared, whatever the client
// sent. Spans are lenient (one bad span or attribute is dropped, the rest of the batch is kept, because the browser
// does not retry a 400); metrics are strict (a point that does not match the SDK's views is refused as a whole).

const MAX_SPANS = 100;
const MAX_ATTRIBUTES = 32;
const MAX_POINTS = 20;
/** Spans and points are accepted only when they are this close to the server's clock (F9). */
const CLOCK_WINDOW_MS = 60 * 60 * 1000;

/** The one resource identity browser telemetry may carry. The client's own resource is never forwarded. */
export const RUM_SERVICE_NAME = 'teleward-web';
const RESOURCE = { attributes: [{ key: 'service.name', value: { stringValue: RUM_SERVICE_NAME } }] };

/** Text without control characters, format characters (bidi overrides, zero-width) and line or paragraph separators. */
const text = (max: number) => z.string().check(z.maxLength(max), z.regex(/^[^\p{C}\u2028\u2029]*$/u));
const nanos = z.string().check(z.regex(/^[0-9]{1,20}$/));
const smallCount = z.union([z.string().check(z.regex(/^[0-9]{1,4}$/)), z.int().check(z.minimum(0), z.maximum(9999))]);
const attributeKey = z.string().check(z.regex(/^[a-z][A-Za-z0-9_.-]{0,63}$/));

const value = z.object({
	stringValue: z.optional(text(512)),
	intValue: z.optional(z.union([z.string().check(z.regex(/^-?[0-9]{1,19}$/)), z.int()])),
	doubleValue: z.optional(z.number()),
	boolValue: z.optional(z.boolean()),
});
const attribute = z.object({ key: attributeKey, value });
/** A list whose bad entries become `null` (dropped later) instead of failing the batch. */
const lenientList = <T extends z.ZodMiniType>(item: T, max: number) =>
	z.optional(z.array(z.catch(z.nullable(item), null)).check(z.maxLength(max)));

const Span = z.object({
	traceId: TraceId,
	spanId: SpanId,
	parentSpanId: z.optional(z.union([z.literal(''), SpanId])),
	name: text(256),
	kind: z.catch(z.optional(z.int().check(z.minimum(0), z.maximum(5))), undefined),
	startTimeUnixNano: z.optional(nanos),
	endTimeUnixNano: z.optional(nanos),
	attributes: lenientList(attribute, MAX_ATTRIBUTES),
	events: lenientList(
		z.object({ name: text(128), timeUnixNano: z.optional(nanos), attributes: lenientList(attribute, MAX_ATTRIBUTES) }),
		16,
	),
	status: z.catch(
		z.optional(
			z.object({ code: z.optional(z.int().check(z.minimum(0), z.maximum(2))), message: z.optional(text(128)) }),
		),
		undefined,
	),
});

export const TracesBody = z.strictObject({
	resourceSpans: z
		.array(
			z.object({
				scopeSpans: z
					.array(
						z.object({
							scope: z.catch(z.optional(z.object({ name: text(64), version: z.optional(text(32)) })), undefined),
							spans: z.array(z.catch(z.nullable(Span), null)).check(z.maxLength(MAX_SPANS)),
						}),
					)
					.check(z.maxLength(4)),
			}),
		)
		.check(z.maxLength(4)),
});

const measure = z.number().check(z.minimum(0), z.maximum(10_000_000));
const Point = z.object({
	startTimeUnixNano: z.optional(nanos),
	timeUnixNano: nanos,
	count: smallCount,
	sum: z.optional(measure),
	min: z.optional(measure),
	max: z.optional(measure),
	bucketCounts: z.array(smallCount).check(z.maxLength(16)),
	explicitBounds: z.array(measure).check(z.maxLength(15)),
	attributes: z.optional(
		z
			.array(z.object({ key: z.literal(ROUTE_ATTRIBUTE), value: z.object({ stringValue: text(128) }) }))
			.check(z.maxLength(1)),
	),
});
type PointInput = z.infer<typeof Point>;

/** A point of the instrument must carry the SDK view's bounds, one more bucket than bounds, and counts adding up to `count`. */
function matchesView(name: keyof typeof WEB_VITAL_BOUNDARIES, point: PointInput): boolean {
	const bounds = WEB_VITAL_BOUNDARIES[name];
	if (point.explicitBounds.length !== bounds.length || point.explicitBounds.some((bound, i) => bound !== bounds[i])) {
		return false;
	}
	if (point.bucketCounts.length !== bounds.length + 1) return false;
	return point.bucketCounts.reduce<number>((sum, count) => sum + Number(count), 0) === Number(point.count);
}

const Metric = z
	.object({
		name: z.enum(WEB_VITAL_INSTRUMENTS),
		unit: z.optional(text(8)),
		histogram: z.object({
			// The SDK exports deltas; the collector's delta-to-cumulative step sums them.
			aggregationTemporality: z.literal(1),
			dataPoints: z.array(Point).check(z.maxLength(MAX_POINTS)),
		}),
	})
	.check(z.refine((metric) => metric.histogram.dataPoints.every((point) => matchesView(metric.name, point))));

export const MetricsBody = z.strictObject({
	resourceMetrics: z
		.array(
			z.object({
				scopeMetrics: z
					.array(
						z.object({
							scope: z.catch(z.optional(z.object({ name: text(64), version: z.optional(text(32)) })), undefined),
							metrics: z.array(Metric).check(z.maxLength(MAX_POINTS)),
						}),
					)
					.check(z.maxLength(4)),
			}),
		)
		.check(z.maxLength(4)),
});

export type TracesPayload = z.infer<typeof TracesBody>;
export type MetricsPayload = z.infer<typeof MetricsBody>;

const withinClock = (stamp: string | undefined, nowMs: number): boolean => {
	if (stamp === undefined) return true;
	const ms = Number(BigInt(stamp) / 1_000_000n);
	return Math.abs(ms - nowMs) <= CLOCK_WINDOW_MS;
};

/** A path segment that is an identifier (digits, a UUID, a long token) rather than a route word. */
const ID_SEGMENT = /^(?:[0-9]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[A-Za-z0-9_-]{24,})$/i;
const URL_ATTRIBUTES = new Set(['http.url', 'url.full', 'http.target']);

/**
 * A URL as a route pattern: origin and path with identifier segments as `:id`, no query string, fragment or
 * credentials (F8). Anything that is not a plain http(s) or relative URL is dropped.
 */
export function scrubUrl(raw: string): string | undefined {
	let url: URL;
	try {
		url = new URL(raw, 'http://relative.invalid');
	} catch {
		return undefined;
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
	const path = url.pathname
		.split('/')
		.map((segment) => (ID_SEGMENT.test(segment) ? ':id' : segment))
		.join('/');
	return (/^[a-z][a-z0-9+.-]*:/i.test(raw) ? url.origin : '') + path;
}

type Attribute = z.infer<typeof attribute>;

function cleanAttributes(list: readonly (Attribute | null)[] | undefined): Attribute[] | undefined {
	if (!list) return undefined;
	const kept: Attribute[] = [];
	for (const entry of list) {
		if (!entry) continue;
		const raw = entry.value.stringValue;
		if (URL_ATTRIBUTES.has(entry.key) && raw !== undefined) {
			const scrubbed = scrubUrl(raw);
			if (scrubbed === undefined) continue;
			kept.push({ key: entry.key, value: { stringValue: scrubbed } });
		} else kept.push(entry);
	}
	return kept;
}

export interface PreparedTraces {
	body: { resourceSpans: object[] };
	spans: number;
	dropped: number;
	/** Spans removed for a timestamp outside the clock window, a subset of `dropped`. */
	stale: number;
}

/**
 * The body to forward for a parsed trace batch: invalid or out-of-window spans removed, attributes cleaned and URLs
 * scrubbed, every resource replaced by the server's.
 */
export function prepareTraces(parsed: TracesPayload, nowMs: number): PreparedTraces {
	let spans = 0;
	let dropped = 0;
	let stale = 0;
	const resourceSpans = parsed.resourceSpans.map((resource) => ({
		resource: RESOURCE,
		scopeSpans: resource.scopeSpans.map((scope) => ({
			...scope,
			spans: scope.spans.flatMap((span) => {
				if (!span) {
					dropped++;
					return [];
				}
				const times = [
					span.startTimeUnixNano,
					span.endTimeUnixNano,
					...(span.events ?? []).map((e) => e?.timeUnixNano),
				];
				if (!times.every((stamp) => withinClock(stamp, nowMs))) {
					dropped++;
					stale++;
					return [];
				}
				spans++;
				return [
					{
						...span,
						attributes: cleanAttributes(span.attributes),
						events: span.events?.flatMap((event) =>
							event ? [{ ...event, attributes: cleanAttributes(event.attributes) }] : [],
						),
					},
				];
			}),
		})),
	}));
	return { body: { resourceSpans }, spans, dropped, stale };
}

/** The body to forward for a parsed metrics batch, or `undefined` when a point's time is outside the clock window. */
export function prepareMetrics(parsed: MetricsPayload, nowMs: number): { resourceMetrics: object[] } | undefined {
	const inWindow = parsed.resourceMetrics.every((resource) =>
		resource.scopeMetrics.every((scope) =>
			scope.metrics.every((metric) =>
				metric.histogram.dataPoints.every(
					(point) => withinClock(point.timeUnixNano, nowMs) && withinClock(point.startTimeUnixNano, nowMs),
				),
			),
		),
	);
	if (!inWindow) return undefined;
	return {
		resourceMetrics: parsed.resourceMetrics.map((resource) => ({
			resource: RESOURCE,
			scopeMetrics: resource.scopeMetrics.map((scope) => ({
				...scope,
				metrics: scope.metrics.map((metric) => ({
					...metric,
					histogram: {
						...metric.histogram,
						dataPoints: metric.histogram.dataPoints.map((point) => ({
							...point,
							attributes: point.attributes?.map((entry) => ({
								key: entry.key,
								value: { stringValue: routeLabel(entry.value.stringValue) },
							})),
						})),
					},
				})),
			})),
		})),
	};
}

/** True when the raw body carries an exponential histogram, which the endpoint answers with its own reason. */
export function hasExponentialHistogram(raw: unknown): boolean {
	const resources = (raw as { resourceMetrics?: unknown })?.resourceMetrics;
	if (!Array.isArray(resources)) return false;
	return resources.some((resource) =>
		((resource as { scopeMetrics?: unknown })?.scopeMetrics as unknown[] | undefined)?.some?.((scope) =>
			((scope as { metrics?: unknown })?.metrics as unknown[] | undefined)?.some?.(
				(metric) => typeof metric === 'object' && metric !== null && 'exponentialHistogram' in metric,
			),
		),
	);
}
