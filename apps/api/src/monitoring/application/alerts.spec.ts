import type { Alert, DomainEvent } from '@teleward/domain';
import { describe, expect, it } from 'vitest';
import { acknowledgeAlert, listAlerts, MAX_ALERTS } from './alerts.js';
import type { MonitoringStore, MonitoringTx } from './ports.js';

const ALERT: Alert = {
	id: 'alert-1',
	stationId: 'icu-1',
	severity: 'critical',
	observationId: 'obs-1',
	code: 'Heart rate',
	value: '155',
	unit: '/min',
	acknowledgedBy: null,
	acknowledgedAt: null,
	createdAt: new Date('2026-12-01T10:00:00Z'),
};
const NOW = new Date('2026-12-01T10:05:00Z');

function memoryStore(initial: Alert[]) {
	const alerts = new Map(initial.map((alert) => [alert.id, alert]));
	const wardEvents: [string, string][] = [];
	const outbox: DomainEvent[] = [];
	const asked: number[] = [];
	const store: MonitoringStore = {
		async transaction(work) {
			const tx: Partial<MonitoringTx> = {
				async lockAlert(id, stations) {
					const alert = alerts.get(id);
					return alert && stations.has(alert.stationId) ? alert : undefined;
				},
				async saveAcknowledgement(alert) {
					alerts.set(alert.id, alert);
				},
				async appendWardEvent(station, type) {
					wardEvents.push([station, type]);
					return wardEvents.length;
				},
				async raise(event) {
					outbox.push(event);
				},
			};
			return work(tx as MonitoringTx);
		},
		async listAlerts(_station, limit) {
			asked.push(limit);
			return [...alerts.values()].slice(0, limit);
		},
	};
	return { store, alerts, wardEvents, outbox, asked };
}

describe('acknowledgeAlert', () => {
	it('records the first acknowledger, a Ward event and an outbox event', async () => {
		const { store, alerts, wardEvents, outbox } = memoryStore([ALERT]);
		const outcome = await acknowledgeAlert(store, 'alert-1', 'nurse-1', new Set(['icu-1']), () => NOW);

		expect(outcome).toMatchObject({ changed: true, alert: { acknowledgedBy: 'nurse-1', acknowledgedAt: NOW } });
		expect(alerts.get('alert-1')!.acknowledgedBy).toBe('nurse-1');
		expect(wardEvents).toEqual([['icu-1', 'alert.acknowledged']]);
		expect(outbox.map((event) => event.type)).toEqual(['monitoring.alert.acknowledged']);
	});

	it('keeps the first acknowledger and writes nothing for the second', async () => {
		const { store, wardEvents, outbox } = memoryStore([ALERT]);
		await acknowledgeAlert(store, 'alert-1', 'nurse-1', new Set(['icu-1']), () => NOW);
		const second = await acknowledgeAlert(store, 'alert-1', 'doctor-1', new Set(['icu-1']), () => NOW);

		expect(second).toMatchObject({ changed: false, alert: { acknowledgedBy: 'nurse-1' } });
		expect(wardEvents).toHaveLength(1);
		expect(outbox).toHaveLength(1);
	});

	it('answers undefined for an Alert of another Station, as for one that does not exist', async () => {
		const { store, wardEvents } = memoryStore([ALERT]);

		await expect(acknowledgeAlert(store, 'alert-1', 'nurse-1', new Set(['icu-2']), () => NOW)).resolves.toBeUndefined();
		await expect(acknowledgeAlert(store, 'missing', 'nurse-1', new Set(['icu-1']), () => NOW)).resolves.toBeUndefined();
		expect(wardEvents).toEqual([]);
	});

	it('does not open a transaction for a caller with no Station', async () => {
		const { store, wardEvents } = memoryStore([ALERT]);
		await expect(acknowledgeAlert(store, 'alert-1', 'nurse-1', new Set(), () => NOW)).resolves.toBeUndefined();
		expect(wardEvents).toEqual([]);
	});
});

describe('listAlerts', () => {
	it('asks for at most MAX_ALERTS, however many the caller wants', async () => {
		const { store, asked } = memoryStore([ALERT]);
		await listAlerts(store, 'icu-1', 5000);
		await listAlerts(store, 'icu-1', 10);
		await listAlerts(store, 'icu-1');

		expect(asked).toEqual([MAX_ALERTS, 10, MAX_ALERTS]);
	});
});
