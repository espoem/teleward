import { propagation, ROOT_CONTEXT, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { Pool } from 'pg';
import type { SQSBatchItemFailure, SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { AlertCloudEvent } from '@teleward/monitoring-protocol';
import { getConfig } from '../directory-consumer/config.js';
import { initTelemetry, type FunctionTelemetry } from '../telemetry.js';
import { summaryOf } from './summary.js';

export type Queryable = Pick<Pool, 'query'>;

export interface NotifierLogger {
	info(message: string, fields: Record<string, unknown>): void;
	error(message: string, fields: Record<string, unknown>): void;
}

const consoleLogger: NotifierLogger = {
	info: (message, fields) => console.log(message, JSON.stringify(fields)),
	error: (message, fields) => console.error(message, JSON.stringify(fields)),
};

export type NotifyOutcome = 'sent' | 'duplicate' | 'stale';

/**
 * Records the notification of one Alert event, once, and only if the event is the newest of its Alert that this
 * consumer has seen. One statement does both checks: the version row of the Alert moves forward only when the
 * event's `aggregateversion` is higher, and only then is the notification inserted. The CloudEvent id is also the
 * primary key of the notification, so a duplicate delivery inserts nothing. Two consumers racing on one Alert queue
 * on the version row's lock; the loser sees the winner's version and applies nothing.
 *
 * The id is the outbox row id, which stays the same however often the relay publishes the row; the id EventBridge
 * assigns to each PutEvents entry does not, and is never used.
 *
 * - `sent`: applied.
 * - `duplicate`: this event was applied before.
 * - `stale`: a newer event of the same Alert was applied first; this older one is dropped, never applied over it.
 */
export async function notify(db: Queryable, event: AlertCloudEvent): Promise<NotifyOutcome> {
	const { data } = event;
	const result = await db.query(
		`WITH applied AS (
		   INSERT INTO monitoring_alert_versions (alert_id, version) VALUES ($1::uuid, $2::integer)
		   ON CONFLICT (alert_id) DO UPDATE SET version = EXCLUDED.version
		   WHERE monitoring_alert_versions.version < EXCLUDED.version
		   RETURNING alert_id
		 )
		 INSERT INTO monitoring_alert_notifications (event_id, event_type, alert_id, station_id, severity, summary, occurred_at)
		 SELECT $3::uuid, $4::text, alert_id, $5::text, $6::text, $7::text, $8::timestamptz FROM applied
		 ON CONFLICT (event_id) DO NOTHING`,
		[
			data.alertId,
			event.aggregateversion,
			event.id,
			event.type,
			data.stationId,
			'severity' in data ? data.severity : null,
			summaryOf(event),
			event.time,
		],
	);
	if (result.rowCount === 1) return 'sent';
	const known = await db.query('SELECT 1 FROM monitoring_alert_notifications WHERE event_id = $1', [event.id]);
	return known.rowCount === 1 ? 'duplicate' : 'stale';
}

/**
 * `notify` inside a consumer span that continues the trace of the message: the CloudEvent's `traceparent` (written by
 * the api's outbox relay) names the parent. The context is read with the propagator, never parsed by hand; an event
 * without a valid `traceparent` starts a trace of its own. Without an SDK in the runtime the span is not recorded.
 */
function notifyInTrace(db: Queryable, event: AlertCloudEvent, messageId: string): Promise<NotifyOutcome> {
	const parent = propagation.extract(ROOT_CONTEXT, event.traceparent ? { traceparent: event.traceparent } : {});
	return trace.getTracer('teleward-alert-notifier').startActiveSpan(
		'alert.notify',
		{
			kind: SpanKind.CONSUMER,
			attributes: {
				'messaging.system': 'aws_sqs',
				'messaging.operation.type': 'process',
				'messaging.message.id': messageId,
				'teleward.event.type': event.type,
			},
		},
		parent,
		async (span) => {
			try {
				const outcome = await notify(db, event);
				span.setAttribute('teleward.notification.outcome', outcome);
				return outcome;
			} catch (error) {
				span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.name : 'unknown' });
				throw error;
			} finally {
				span.end();
			}
		},
	);
}

/**
 * SQS batch consumer (ReportBatchItemFailures). Each record succeeds or fails alone: a record that is not an Alert
 * CloudEvent, or whose write fails, is reported in `batchItemFailures`, so SQS redelivers only that message and moves it
 * to the dead-letter queue after maxReceiveCount. Logs carry the message id and an error name, never the body or the
 * error text.
 */
export function createAlertNotifier(db: Queryable, log: NotifierLogger = consoleLogger) {
	return async function consume(event: SQSEvent): Promise<SQSBatchResponse> {
		const batchItemFailures: SQSBatchItemFailure[] = [];
		for (const record of event.Records) {
			try {
				const parsed = AlertCloudEvent.safeParse(JSON.parse(record.body));
				if (!parsed.success) throw new RangeError('not an Alert CloudEvent');
				const outcome = await notifyInTrace(db, parsed.data, record.messageId);
				log.info('alert notification', { messageId: record.messageId, eventId: parsed.data.id, outcome });
			} catch (error) {
				log.error('alert notification failed', {
					messageId: record.messageId,
					error: error instanceof Error ? error.name : 'unknown',
				});
				batchItemFailures.push({ itemIdentifier: record.messageId });
			}
		}
		return { batchItemFailures };
	};
}

/**
 * The Lambda entry point around a consumer: the spans of the invocation are flushed before it returns, because the
 * execution environment is frozen afterwards and a batch exporter would never send them.
 */
export function createLambdaHandler(
	consume: (event: SQSEvent) => Promise<SQSBatchResponse>,
	telemetry: Pick<FunctionTelemetry, 'flush'>,
) {
	return async function lambdaHandler(event: SQSEvent): Promise<SQSBatchResponse> {
		try {
			return await consume(event);
		} finally {
			await telemetry.flush().catch((error: unknown) => {
				console.error('alert notifier telemetry flush failed:', error instanceof Error ? error.name : 'unknown');
			});
		}
	};
}

let entry: ReturnType<typeof createLambdaHandler> | undefined;

/** Lambda entry point. The pool and the telemetry are built once per execution environment. */
export async function handler(event: SQSEvent): Promise<SQSBatchResponse> {
	if (!entry) {
		const telemetry = initTelemetry();
		const pool = new Pool({ connectionString: getConfig().DATABASE_URL, max: 2 });
		pool.on('error', (error) => console.error('alert notifier pool error:', error.name));
		entry = createLambdaHandler(createAlertNotifier(pool), telemetry);
	}
	return entry(event);
}
