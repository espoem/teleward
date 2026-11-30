import { context as activeContext, propagation } from '@opentelemetry/api';
import { sql } from 'drizzle-orm';
import type { DomainEvent } from '@teleward/domain';
import type { Database } from './database.js';
import { outbox, outboxAggregateVersions } from './schema.js';

/** An open transaction (or the database): the one thing `appendToOutbox` needs is `insert`. */
export type MinimalTransaction = Pick<Database, 'insert'>;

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
 * Gives the next version of an aggregate: 1 for its first event, then 2, 3 ... The counter row is incremented in
 * the caller's transaction, so its row lock queues concurrent writers of one aggregate: version order is commit
 * order, and no two rows of an aggregate share a version.
 */
async function nextVersion(tx: MinimalTransaction, aggregateType: string, aggregateId: string): Promise<number> {
	const [counter] = await tx
		.insert(outboxAggregateVersions)
		.values({ aggregateType, aggregateId, lastVersion: 1 })
		.onConflictDoUpdate({
			target: [outboxAggregateVersions.aggregateType, outboxAggregateVersions.aggregateId],
			set: { lastVersion: sql`${outboxAggregateVersions.lastVersion} + 1` },
		})
		.returning({ version: outboxAggregateVersions.lastVersion });
	return counter!.version;
}

/**
 * Appends a domain event to the outbox table in the caller's transaction, with the next version of its aggregate.
 * The CloudEvent carries that version as the `aggregateversion` extension, so a consumer can apply events in order.
 */
export async function appendToOutbox(
	tx: MinimalTransaction,
	event: DomainEvent,
	options: OutboxOptions,
): Promise<void> {
	const context = options.aggregateType;
	const aggregateVersion = await nextVersion(tx, context, options.aggregateId);
	await tx.insert(outbox).values({
		id: event.id,
		aggregateType: context,
		aggregateId: options.aggregateId,
		aggregateVersion,
		eventType: event.type,
		payload: {
			specversion: '1.0',
			id: event.id,
			source: `/teleward/${context}`,
			type: event.type,
			time: event.occurredAt,
			aggregateversion: aggregateVersion,
			data: event.data,
		},
		traceContext: options.traceContext === undefined ? currentTraceContext() : options.traceContext,
		createdAt: new Date(event.occurredAt),
		publishedAt: null,
		attempts: 0,
	});
}
