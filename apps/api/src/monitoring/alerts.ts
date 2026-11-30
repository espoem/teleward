import { eq } from 'drizzle-orm';
import type { Database } from '../infrastructure/persistence/database.js';
import { monitoringAlerts, monitoringWardEvents } from '../infrastructure/persistence/schema.js';
import { appendToOutbox } from '../infrastructure/persistence/outbox.js';
import { createDomainEvent } from '@teleward/domain';
import { broadcast } from './broadcaster.js';
import type { Severity } from './thresholds.js';

export interface RaiseAlertInput {
	stationId: string;
	bedId?: string | null;
	severity: Severity;
	message: string;
	observationId?: string | null;
}

export async function raiseAlert(db: Database, input: RaiseAlertInput): Promise<string> {
	let alertId = '';
	let seq = 0;
	await db.transaction(async (tx) => {
		const [row] = await tx
			.insert(monitoringAlerts)
			.values({
				stationId: input.stationId,
				bedId: input.bedId ?? null,
				severity: input.severity,
				message: input.message,
			})
			.returning({ id: monitoringAlerts.id });
		alertId = row!.id;

		const event = createDomainEvent('monitoring.alert.raised', {
			alertId,
			stationId: input.stationId,
			bedId: input.bedId ?? null,
			severity: input.severity,
			message: input.message,
			observationId: input.observationId ?? null,
		});

		await appendToOutbox(tx, event, {
			aggregateType: 'alert',
			aggregateId: alertId,
		});

		// Durable per-ward sequence for SSE replay.
		const [max] = await tx
			.select({ max: monitoringWardEvents.seq })
			.from(monitoringWardEvents)
			.where(eq(monitoringWardEvents.stationId, input.stationId));
		seq = Number(max?.max ?? 0) + 1;
		await tx.insert(monitoringWardEvents).values({
			stationId: input.stationId,
			seq,
			eventType: 'alert',
			payload: {
				id: alertId,
				type: 'alert',
				severity: input.severity,
				message: input.message,
				stationId: input.stationId,
				bedId: input.bedId ?? null,
				createdAt: new Date().toISOString(),
			},
		});
	});

	broadcast(input.stationId, 'alert', String(seq), {
		id: alertId,
		type: 'alert',
		severity: input.severity,
		message: input.message,
		stationId: input.stationId,
		bedId: input.bedId ?? null,
	});
	return alertId;
}

export async function acknowledgeAlert(db: Database, alertId: string, acknowledgedBy: string): Promise<boolean> {
	const result = await db
		.update(monitoringAlerts)
		.set({ acknowledgedBy, acknowledgedAt: new Date() })
		.where(eq(monitoringAlerts.id, alertId))
		.returning({ id: monitoringAlerts.id });
	return result.length > 0;
}
