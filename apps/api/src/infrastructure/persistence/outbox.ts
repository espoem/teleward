import type { DomainEvent } from '@teleward/domain';
import { outbox } from './schema.js';

export interface MinimalTransaction {
	insert: (table: typeof outbox) => {
		values: (values: typeof outbox.$inferInsert) => Promise<unknown>;
	};
}

export interface OutboxOptions {
	aggregateType?: string;
	aggregateId?: string;
	traceContext?: Record<string, unknown> | null;
}

/**
 * Appends a domain event to the outbox table in the caller's transaction.
 */
export async function appendToOutbox(
	tx: MinimalTransaction,
	event: DomainEvent,
	options: OutboxOptions = {},
): Promise<void> {
	const context = options.aggregateType ?? event.type.split('.')[0] ?? 'unknown';
	await tx.insert(outbox).values({
		id: event.id,
		aggregateType: context,
		aggregateId: options.aggregateId ?? event.id,
		eventType: event.type,
		payload: {
			specversion: '1.0',
			id: event.id,
			source: `/teleward/${context}`,
			type: event.type,
			time: event.occurredAt,
			data: event.data,
		},
		traceContext: options.traceContext ?? null,
		createdAt: new Date(event.occurredAt),
		publishedAt: null,
		attempts: 0,
	});
}
