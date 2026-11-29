import { Pool } from 'pg';
import type { SQSBatchItemFailure, SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { getConfig } from './config.js';
import { upsertProvider, type Queryable } from './store.js';
import { createValidator } from './validate.js';

export interface ConsumerLogger {
	error(message: string, fields: Record<string, unknown>): void;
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
				await upsertProvider(db, result.event);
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

let consumer: ReturnType<typeof createDirectoryConsumer> | undefined;

/** Lambda entry point. The pool and the validator are built once per execution environment. */
export async function handler(event: SQSEvent): Promise<SQSBatchResponse> {
	if (!consumer) {
		const pool = new Pool({ connectionString: getConfig().DATABASE_URL, max: 2 });
		pool.on('error', (error) => console.error('directory consumer pool error:', error.name));
		consumer = createDirectoryConsumer(pool);
	}
	return consumer(event);
}
