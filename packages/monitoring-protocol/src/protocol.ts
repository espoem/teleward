// The wire contract between the api and the dashboard for live Monitoring data: vital-sign Observations, threshold
// Alerts and their acknowledgement. The api writes each as a Ward event, a numbered row per Station, and streams
// them as Server-Sent Events (WHATWG SSE). The SSE `id` is the Ward event's sequence number, so `Last-Event-ID`
// resumes exactly where a client stopped.
import * as z from 'zod/mini';

/** How far a reading is from its normal range. Alerts exist for `warning` and `critical`; `normal` is a reading. */
export const SEVERITIES = ['normal', 'warning', 'critical'] as const;
export const Severity = z.enum(SEVERITIES);
export type Severity = z.infer<typeof Severity>;

/** Station ids are lowercase slugs, for example `icu-1`. Anchored, with one quantified class: linear on any input. */
export const STATION_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const StationId = z.string().check(z.regex(STATION_ID_PATTERN));
export type StationId = z.infer<typeof StationId>;

/** The SSE event names, which are also the Ward event types. */
export const WARD_EVENT_TYPES = ['observation', 'alert.raised', 'alert.acknowledged'] as const;
export type WardEventType = (typeof WARD_EVENT_TYPES)[number];

/** Sent when the client's `Last-Event-ID` is older than the replay window: refetch the Alerts, then follow the stream. */
export const RESET_EVENT = 'reset';

export const wardEventsPath = (stationId: StationId): string => `/stations/${stationId}/events`;

/** Digits without a leading zero, at most 15 so every value is a safe integer. `0` is the position before the first event. */
const EVENT_ID_PATTERN = /^(?:0|[1-9]\d{0,14})$/;
const EventId = z.string().check(z.regex(EVENT_ID_PATTERN));

/** The sequence number a `Last-Event-ID` header names, `undefined` when it is not one this api issued. */
export function parseEventId(value: string): number | undefined {
	return EventId.safeParse(value).success ? Number(value) : undefined;
}

const Id = z.uuid();
const Instant = z.iso.datetime();
// Bounds match FHIR (`code.text` 200, `valueString` 500, `unit` 50) and the CHECK constraints of `monitoring_alerts`.
// An Alert's value is a number's text, so it is far shorter than a free-text value. The longest notification summary
// these bounds allow is under 400 characters, inside the 500 the notifications table accepts.
const NoControls = z.regex(/^[^\p{Cc}]+$/u);
const Code = z.string().check(z.minLength(1), z.maxLength(200), NoControls);
const Unit = z.string().check(z.minLength(1), z.maxLength(50), NoControls);
const ObservedValue = z.string().check(z.minLength(1), z.maxLength(500), NoControls);
const AlertValue = z.string().check(z.minLength(1), z.maxLength(32), NoControls);

export const ObservationPayload = z.object({
	stationId: StationId,
	observationId: Id,
	patientId: Id,
	code: Code,
	value: ObservedValue,
	unit: z.nullable(Unit),
	effectiveAt: Instant,
	/** `undefined` when no Threshold covers the vital or the value is no number. */
	severity: z.optional(Severity),
});
export type ObservationPayload = z.infer<typeof ObservationPayload>;

export const AlertRaisedPayload = z.object({
	alertId: Id,
	stationId: StationId,
	observationId: Id,
	severity: z.enum(['warning', 'critical']),
	code: Code,
	value: AlertValue,
	unit: z.nullable(Unit),
	createdAt: Instant,
});
export type AlertRaisedPayload = z.infer<typeof AlertRaisedPayload>;

export const AlertAcknowledgedPayload = z.object({
	alertId: Id,
	stationId: StationId,
	acknowledgedBy: z.string().check(z.minLength(1), z.maxLength(128), z.regex(/^[\x21-\x7e]+$/)),
	acknowledgedAt: Instant,
});
export type AlertAcknowledgedPayload = z.infer<typeof AlertAcknowledgedPayload>;

/** One decoded Ward event as a client holds it. `seq` is the SSE `id`. */
export const WardEvent = z.discriminatedUnion('type', [
	z.object({ type: z.literal('observation'), seq: z.number(), data: ObservationPayload }),
	z.object({ type: z.literal('alert.raised'), seq: z.number(), data: AlertRaisedPayload }),
	z.object({ type: z.literal('alert.acknowledged'), seq: z.number(), data: AlertAcknowledgedPayload }),
]);
export type WardEvent = z.infer<typeof WardEvent>;

/** An SSE message (`id`, `event`, `data` text) as a Ward event, or `undefined` when any part is not valid. */
export function decodeWardEvent(message: { id?: string; event?: string; data: string }): WardEvent | undefined {
	const type = WARD_EVENT_TYPES.find((candidate) => candidate === message.event);
	const seq = message.id === undefined ? undefined : parseEventId(message.id);
	if (type === undefined || seq === undefined) return undefined;
	let json: unknown;
	try {
		json = JSON.parse(message.data);
	} catch {
		return undefined;
	}
	const parsed = WardEvent.safeParse({ type, seq, data: json });
	return parsed.success ? parsed.data : undefined;
}

/** A W3C trace id: 32 lower-case hex digits, not all zero. Fixed length and no quantifier overlap, so no backtracking. */
export const TraceId = z.string().check(z.regex(/^(?!0{32}$)[0-9a-f]{32}$/));
/** A W3C span id: 16 lower-case hex digits, not all zero. */
export const SpanId = z.string().check(z.regex(/^(?!0{16}$)[0-9a-f]{16}$/));

/** `version-traceid-parentid-flags`: the same ids as above, and any version but `ff`. */
const TRACEPARENT = /^(?!ff)[0-9a-f]{2}-(?!0{32}-)[0-9a-f]{32}-(?!0{16}-)[0-9a-f]{16}-[0-9a-f]{2}$/;

/**
 * A W3C `traceparent`, in the shape the propagator would accept: anchored (a trailing newline fails), lower-case hex,
 * no all-zero ids, never version `ff`. Every place that takes a trace context from outside (the CloudEvent, an outbox
 * row, a WebSocket handshake, an SSE request) validates it with this one schema.
 */
export const Traceparent = z.string().check(z.regex(TRACEPARENT));
export type Traceparent = z.infer<typeof Traceparent>;

const cloudEvent = {
	specversion: z.literal('1.0'),
	/** The outbox row id. It stays the same however often the relay publishes the row, so consumers deduplicate on it. */
	id: z.uuid(),
	source: z.string().check(z.minLength(1)),
	/** When the event happened. The relay sends it in the Detail always; the entry `Time` only while EventBridge accepts it. */
	time: Instant,
	/** Position of the event in its aggregate's history (1, 2, 3 ...): a consumer applies an event only if it is newer than the last. */
	aggregateversion: z.int().check(z.gte(1), z.lte(2_147_483_647)),
	/**
	 * W3C trace context of the request that raised the event (CloudEvents distributed tracing extension). The shape is
	 * the one the propagator would accept: version `ff`, an all-zero trace id and an all-zero parent id are invalid.
	 */
	traceparent: z.optional(Traceparent),
};

/** The CloudEvents 1.0 envelope of an Alert event, as the outbox relay publishes it and the notifier reads it. */
export const AlertCloudEvent = z.discriminatedUnion('type', [
	z.object({ ...cloudEvent, type: z.literal('monitoring.alert.raised'), data: AlertRaisedPayload }),
	z.object({ ...cloudEvent, type: z.literal('monitoring.alert.acknowledged'), data: AlertAcknowledgedPayload }),
]);
export type AlertCloudEvent = z.infer<typeof AlertCloudEvent>;
