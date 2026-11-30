import { Pool } from 'pg';
import type { SQSBatchItemFailure, SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { AlertCloudEvent } from '@teleward/monitoring-protocol';
import { getConfig } from '../directory-consumer/config.js';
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

/**
 * Records the notification of one Alert event, once. The CloudEvent id is the primary key, so the INSERT is the
 * idempotency check and the delivery in one atomic statement: a duplicate delivery inserts nothing and reports
 * `duplicate`. The id is the outbox row id, which stays the same however often the relay publishes the row; the
 * id EventBridge assigns to each PutEvents entry does not, and is never used.
 */
export async function notify(db: Queryable, event: AlertCloudEvent): Promise<'sent' | 'duplicate'> {
	const { data } = event;
	const result = await db.query(
		`INSERT INTO monitoring_alert_notifications (event_id, event_type, alert_id, station_id, severity, summary, occurred_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7)
		 ON CONFLICT (event_id) DO NOTHING`,
		[
			event.id,
			event.type,
			data.alertId,
			data.stationId,
			'severity' in data ? data.severity : null,
			summaryOf(event),
			event.time,
		],
	);
	return result.rowCount === 1 ? 'sent' : 'duplicate';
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
				const outcome = await notify(db, parsed.data);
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

let notifier: ReturnType<typeof createAlertNotifier> | undefined;

/** Lambda entry point. The pool is built once per execution environment. */
export async function handler(event: SQSEvent): Promise<SQSBatchResponse> {
	if (!notifier) {
		const pool = new Pool({ connectionString: getConfig().DATABASE_URL, max: 2 });
		pool.on('error', (error) => console.error('alert notifier pool error:', error.name));
		notifier = createAlertNotifier(pool);
	}
	return notifier(event);
}
