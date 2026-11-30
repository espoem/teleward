import { and, eq, sql } from 'drizzle-orm';
import { monitoringAlerts, monitoringWardEvents } from './schema.js';

import { appendToOutbox } from './outbox.js';
import { createDomainEvent } from '@teleward/domain';
import type { MinimalTransaction } from './outbox.js';

export interface AlertRow {
	id: string;
	stationId: string;
	bedId: string | null;
	severity: string;
	message: string | null;
	acknowledgedBy: string | null;
	acknowledgedAt: Date | null;
	createdAt: Date;
	seq?: number;
}

export interface RaiseAlertInput {
	stationId: string;
	bedId?: string;
	severity: 'normal' | 'warning' | 'critical';
	message?: string;
}

export async function nextWardSeq(tx: MinimalTransaction & { select: any }, stationId: string): Promise<number> {
	const [row] = await tx
		.select({ seq: sql<number>`coalesce(max(${monitoringWardEvents.seq}), 0)` })
		.from(monitoringWardEvents)
		.where(eq(monitoringWardEvents.stationId, stationId));
	return Number(row?.seq ?? 0) + 1;
}

export async function raiseAlert(tx: any, input: RaiseAlertInput): Promise<AlertRow> {
	const [alert] = await tx
		.insert(monitoringAlerts)
		.values({
			stationId: input.stationId,
			bedId: input.bedId ?? null,
			severity: input.severity,
			message: input.message ?? null,
		})
		.returning();
	const seq = await nextWardSeq(tx, input.stationId);
	await tx.insert(monitoringWardEvents).values({
		stationId: input.stationId,
		seq,
		eventType: 'alert',
		payload: {
			alertId: alert.id,
			severity: alert.severity,
			bedId: alert.bedId,
			message: alert.message,
			createdAt: alert.createdAt,
		},
	});
	const event = createDomainEvent('monitoring.alert.raised', {
		alertId: alert.id,
		stationId: input.stationId,
		bedId: input.bedId ?? null,
		severity: input.severity,
		message: input.message ?? null,
	});
	await appendToOutbox(tx, event, {
		aggregateType: 'monitoring_alert',
		aggregateId: alert.id,
	});
	(alert as AlertRow).seq = seq;
	return alert as AlertRow;
}

export async function acknowledgeAlert(
	tx: any,
	alertId: string,
	acknowledgedBy: string,
): Promise<AlertRow | undefined> {
	const [alert] = await tx
		.update(monitoringAlerts)
		.set({ acknowledgedBy, acknowledgedAt: new Date() })
		.where(eq(monitoringAlerts.id, alertId))
		.returning();
	if (!alert) return undefined;
	const seq = await nextWardSeq(tx, alert.stationId);
	await tx.insert(monitoringWardEvents).values({
		stationId: alert.stationId,
		seq,
		eventType: 'alert.acknowledged',
		payload: { alertId: alert.id, acknowledgedBy, acknowledgedAt: alert.acknowledgedAt },
	});
	const event = createDomainEvent('monitoring.alert.acknowledged', {
		alertId: alert.id,
		stationId: alert.stationId,
		acknowledgedBy,
	});
	await appendToOutbox(tx, event, {
		aggregateType: 'monitoring_alert',
		aggregateId: alert.id,
	});
	(alert as AlertRow).seq = seq;
	return alert as AlertRow;
}

export async function listAlerts(db: any, stationId?: string): Promise<AlertRow[]> {
	const q = db.select().from(monitoringAlerts);
	if (stationId) q.where(eq(monitoringAlerts.stationId, stationId));
	return (await q.orderBy(monitoringAlerts.createdAt)) as AlertRow[];
}

export async function loadWardEventsAfter(
	db: any,
	stationId: string,
	afterSeq: number,
	limit = 1000,
): Promise<Array<{ seq: number; eventType: string; payload: unknown; createdAt: Date }>> {
	const rows = await db
		.select()
		.from(monitoringWardEvents)
		.where(and(eq(monitoringWardEvents.stationId, stationId), sql`${monitoringWardEvents.seq} > ${afterSeq}`))
		.orderBy(monitoringWardEvents.seq)
		.limit(limit);
	return rows.map((r: any) => ({
		seq: Number(r.seq),
		eventType: r.eventType,
		payload: r.payload,
		createdAt: r.createdAt,
	}));
}
