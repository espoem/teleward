import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { createDomainEvent } from '@teleward/domain';
import type { AlertAcknowledgedPayload, AlertRaisedPayload } from '@teleward/monitoring-protocol';
import type { Database } from '../infrastructure/persistence/database.js';
import { appendToOutbox } from '../infrastructure/persistence/outbox.js';
import { monitoringAlerts } from '../infrastructure/persistence/schema.js';
import { appendWardEvent, type Executor } from './ward-events.js';
import type { AlertSeverity } from './thresholds.js';

export type AlertRow = typeof monitoringAlerts.$inferSelect;

export interface RaiseAlertInput {
	stationId: string;
	severity: AlertSeverity;
	observation: { id: string; code: string; value: string; unit: string | null };
}

/** The most Alerts one list call returns. */
export const MAX_ALERTS = 100;

/**
 * Raises an Alert in the caller's transaction: the Alert row, its Ward event for SSE and its outbox row for the
 * notification path commit together or not at all.
 */
export async function raiseAlert(tx: Executor, input: RaiseAlertInput): Promise<AlertRow> {
	const { stationId, severity, observation } = input;
	const [alert] = await tx
		.insert(monitoringAlerts)
		.values({
			stationId,
			severity,
			observationId: observation.id,
			code: observation.code,
			value: observation.value,
			unit: observation.unit,
		})
		.returning();
	const row = alert!;
	const payload: AlertRaisedPayload = {
		alertId: row.id,
		stationId,
		observationId: row.observationId,
		severity,
		code: row.code,
		value: row.value,
		unit: row.unit,
		createdAt: row.createdAt.toISOString(),
	};
	await appendWardEvent(tx, stationId, 'alert.raised', payload);
	await appendToOutbox(tx, createDomainEvent('monitoring.alert.raised', payload), {
		aggregateType: 'monitoring',
		aggregateId: row.id,
	});
	return row;
}

export interface AcknowledgeResult {
	alert: AlertRow;
	/** `false` when someone had already acknowledged: the first acknowledger stays, nothing is written. */
	changed: boolean;
}

/**
 * Acknowledges an Alert for `subject`. The UPDATE itself carries the "not yet acknowledged" predicate, so two
 * clinicians who press the button together cannot both win: one gets `changed: true`, the other sees who was first.
 * Only Alerts of the caller's `stations` are visible: an Alert of another Station is indistinguishable from one
 * that does not exist, so its id leaks nothing. Resolves `undefined` in both cases.
 */
export async function acknowledgeAlert(
	db: Database,
	alertId: string,
	subject: string,
	stations: ReadonlySet<string>,
): Promise<AcknowledgeResult | undefined> {
	if (stations.size === 0) return undefined;
	const visible = and(eq(monitoringAlerts.id, alertId), inArray(monitoringAlerts.stationId, [...stations]));
	return db.transaction(async (tx) => {
		const [updated] = await tx
			.update(monitoringAlerts)
			.set({ acknowledgedBy: subject, acknowledgedAt: new Date() })
			.where(and(visible, isNull(monitoringAlerts.acknowledgedAt)))
			.returning();
		if (!updated) {
			const [existing] = await tx.select().from(monitoringAlerts).where(visible);
			return existing ? { alert: existing, changed: false } : undefined;
		}
		const payload: AlertAcknowledgedPayload = {
			alertId: updated.id,
			stationId: updated.stationId,
			acknowledgedBy: subject,
			acknowledgedAt: updated.acknowledgedAt!.toISOString(),
		};
		await appendWardEvent(tx, updated.stationId, 'alert.acknowledged', payload);
		await appendToOutbox(tx, createDomainEvent('monitoring.alert.acknowledged', payload), {
			aggregateType: 'monitoring',
			aggregateId: updated.id,
		});
		return { alert: updated, changed: true };
	});
}

/** The newest Alerts of a Station, newest first (ids are uuidv7, so id order is creation order). */
export function listAlerts(db: Database, stationId: string, limit: number = MAX_ALERTS): Promise<AlertRow[]> {
	return db
		.select()
		.from(monitoringAlerts)
		.where(eq(monitoringAlerts.stationId, stationId))
		.orderBy(desc(monitoringAlerts.id))
		.limit(Math.min(limit, MAX_ALERTS));
}
