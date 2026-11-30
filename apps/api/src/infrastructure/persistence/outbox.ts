import { context as activeContext, propagation } from '@opentelemetry/api';
import type { DomainEvent } from '@teleward/domain';
import { outbox } from './schema.js';

export interface MinimalTransaction {
	insert: (table: typeof outbox) => {
		values: (values: typeof outbox.$inferInsert) => Promise<unknown>;
	};
}

export interface OutboxOptions {
	aggregateType: string;
	aggregateId: string;
	traceContext?: Record<string, unknown> | null;
}

/** The W3C trace context of the active span (`traceparent`, `tracestate`), or `null` outside a trace. */
export function currentTraceContext(): Record<string, string> | null {
	const carrier: Record<string, string> = {};
	propagation.inject(activeContext.active(), carrier);
	return Object.keys(carrier).length > 0 ? carrier : null;
}

/**
 * Appends a domain event to the outbox table in the caller's transaction.
 */
export async function appendToOutbox(
	tx: MinimalTransaction,
	event: DomainEvent,
	options: OutboxOptions,
): Promise<void> {
	const context = options.aggregateType;
	await tx.insert(outbox).values({
		id: event.id,
		aggregateType: context,
		aggregateId: options.aggregateId,
		eventType: event.type,
		payload: {
			specversion: '1.0',
			id: event.id,
			source: `/teleward/${context}`,
			type: event.type,
			time: event.occurredAt,
			data: event.data,
		},
		traceContext: options.traceContext === undefined ? currentTraceContext() : options.traceContext,
		createdAt: new Date(event.occurredAt),
		publishedAt: null,
		attempts: 0,
	});
}
