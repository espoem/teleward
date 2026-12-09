import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import type { SQSBatchItemFailure, SQSBatchResponse, SQSEvent, SQSRecord } from 'aws-lambda';
import { createPool } from '../database.js';
import { parentContextOf } from '@teleward/runtime/trace';
import { createLambdaHandler, initTelemetry } from '../telemetry.js';
import type { ProviderUpsertedEvent } from './contract.js';
import { upsertProvider, type Queryable } from './store.js';
import { createValidator } from './validate.js';

export const SERVICE_NAME = 'teleward-directory-consumer';

export interface ConsumerLogger {
	error(message: string, fields: Record<string, unknown>): void;
}

/**
 * `upsertProvider` inside a consumer span that continues the trace of the message: the CloudEvent's `traceparent`
 * (written by the proxyloom Actor) names the parent, so the trace that starts at the crawl ends in the read model. The
 * context is read with the propagator, never parsed by hand; an event without a usable `traceparent` starts a trace of
 * its own. Without an SDK in the runtime the span is not recorded.
 */
function upsertInTrace(db: Queryable, event: ProviderUpsertedEvent, record: SQSRecord) {
	return trace.getTracer(SERVICE_NAME).startActiveSpan(
		'provider.upsert',
		{
			kind: SpanKind.CONSUMER,
			attributes: {
				'messaging.system': 'aws_sqs',
				'messaging.operation.type': 'process',
				'messaging.message.id': record.messageId,
				'messaging.destination.name': record.eventSourceARN?.split(':').at(-1) ?? 'unknown',
				'teleward.event.type': event.type,
			},
		},
		parentContextOf(event.traceparent),
		async (span) => {
			try {
				const outcome = await upsertProvider(db, event);
				span.setAttribute('teleward.provider.outcome', outcome);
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
 * SQS batch consumer. Each record succeeds or fails alone: a failed record is reported in
 * `batchItemFailures` (the event source mapping enables ReportBatchItemFailures), so SQS redelivers
 * only that message and moves it to the dead-letter queue after maxReceiveCount. Logs carry the
 * message id and an error name, never the body (it is provider data) or the error text.
 */
export function createDirectoryConsumer(
	db: Queryable,
	log: ConsumerLogger = { error: (message, fields) => console.error(message, JSON.stringify(fields)) },
) {
	const validate = createValidator();
	return async function consume(event: SQSEvent): Promise<SQSBatchResponse> {
		const batchItemFailures: SQSBatchItemFailure[] = [];
		for (const record of event.Records) {
			try {
				const result = validate(JSON.parse(record.body));
				if (!result.ok) throw new RangeError(result.reason);
				await upsertInTrace(db, result.event, record);
			} catch (error) {
				log.error('directory consumer record failed', {
					messageId: record.messageId,
					error: error instanceof Error ? error.name : 'unknown',
				});
				batchItemFailures.push({ itemIdentifier: record.messageId });
			}
		}
		return { batchItemFailures };
	};
}

let entry: ReturnType<typeof createLambdaHandler> | undefined;

/** Lambda entry point. The pool, the validator and the telemetry are built once per execution environment. */
export async function handler(event: SQSEvent): Promise<SQSBatchResponse> {
	if (!entry) {
		const telemetry = initTelemetry(SERVICE_NAME);
		const pool = await createPool();
		pool.on('error', (error) => console.error('directory consumer pool error:', error.name));
		entry = createLambdaHandler(createDirectoryConsumer(pool), telemetry, 'directory consumer');
	}
	return entry(event);
}
