import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { eq, isNull, sql } from 'drizzle-orm';
import type { Database } from '../infrastructure/persistence/database.js';
import { outbox } from '../infrastructure/persistence/schema.js';

const BATCH_SIZE = 10;

export interface RelayOptions {
	eventBusName: string;
	client?: EventBridgeClient;
}

export interface RelayResult {
	published: number;
	failed: number;
}

export async function relayOutbox(db: Database, options: RelayOptions): Promise<RelayResult> {
	const client = options.client ?? new EventBridgeClient({});
	let published = 0;
	let failed = 0;

	// Fetch unpublished rows, oldest first, in batches of at most 10.
	const rows = await db
		.select()
		.from(outbox)
		.where(isNull(outbox.publishedAt))
		.orderBy(sql`${outbox.createdAt} asc`)
		.limit(BATCH_SIZE);

	if (rows.length === 0) return { published: 0, failed: 0 };

	const entries = rows.map((row) => ({
		Source: (row.payload as { source?: string }).source ?? 'teleward',
		DetailType: row.eventType,
		Detail: JSON.stringify(row.payload),
		EventBusName: options.eventBusName,
		Time: row.createdAt,
	}));

	const response = await client.send(new PutEventsCommand({ Entries: entries }));
	const results = response.Entries ?? [];

	for (let index = 0; index < rows.length; index++) {
		const row = rows[index]!;
		const result = results[index];
		if (result && !result.ErrorCode) {
			await db.update(outbox).set({ publishedAt: new Date() }).where(eq(outbox.id, row.id));
			published++;
		} else {
			await db
				.update(outbox)
				.set({ attempts: sql`${outbox.attempts} + 1` })
				.where(eq(outbox.id, row.id));
			failed++;
		}
	}

	if ((response.FailedEntryCount ?? 0) > 0) {
		// Surface partial failures to the caller; successful entries are already marked published.
		throw new Error(`outbox relay: ${response.FailedEntryCount} of ${rows.length} entries failed`);
	}

	return { published, failed };
}
