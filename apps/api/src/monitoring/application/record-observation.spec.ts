import {
	defineThresholds,
	type Alert,
	type DomainEvent,
	type NewObservation,
	type Observation,
} from '@teleward/domain';
import { describe, expect, it, vi } from 'vitest';
import type { MonitoringConfig, MonitoringStore, MonitoringTx, NewAlert } from './ports.js';
import { recordObservation } from './record-observation.js';

const STATION = 'icu-1';
const PATIENT = '0198a0f0-0000-7000-8000-000000000003';
const NOW = new Date('2026-12-01T10:00:00Z');

/** An in-memory store: it commits what a transaction did only when the work resolves, like the database. */
function memoryStore() {
	const committed = {
		observations: [] as Observation[],
		alerts: [] as Alert[],
		wardEvents: [] as [string, unknown][],
		outbox: [] as DomainEvent[],
	};
	const store: MonitoringStore = {
		async transaction(work) {
			const pending = {
				observations: [] as Observation[],
				alerts: [] as Alert[],
				wardEvents: [] as [string, unknown][],
				outbox: [] as DomainEvent[],
			};
			const tx: MonitoringTx = {
				async insertObservation(values: NewObservation) {
					const observation = {
						...values,
						id: `obs-${committed.observations.length + pending.observations.length + 1}`,
						version: 1,
						createdAt: NOW,
						updatedAt: NOW,
					};
					pending.observations.push(observation);
					return observation;
				},
				async insertAlert(input: NewAlert) {
					const alert: Alert = {
						id: `alert-${committed.alerts.length + pending.alerts.length + 1}`,
						stationId: input.stationId,
						severity: input.severity,
						observationId: input.observation.id,
						code: input.observation.code,
						value: input.observation.value,
						unit: input.observation.unit,
						acknowledgedBy: null,
						acknowledgedAt: null,
						createdAt: NOW,
					};
					pending.alerts.push(alert);
					return alert;
				},
				async lockAlert() {
					return undefined;
				},
				async saveAcknowledgement() {},
				async appendWardEvent(_station, type, payload) {
					pending.wardEvents.push([type, payload]);
					return pending.wardEvents.length;
				},
				async raise(event) {
					pending.outbox.push(event);
				},
			};
			const result = await work(tx);
			for (const key of Object.keys(pending) as (keyof typeof pending)[])
				(committed[key] as unknown[]).push(...pending[key]);
			return result;
		},
		async listAlerts() {
			return committed.alerts;
		},
	};
	return { store, committed };
}

const config: MonitoringConfig = {
	stationId: STATION,
	thresholds: defineThresholds([
		{ code: 'Heart rate', unit: '/min', warningLow: 50, warningHigh: 110, criticalLow: 40, criticalHigh: 130 },
	]),
};
const reading = (value: string, unit: string | null = '/min', code = 'Heart rate'): NewObservation => ({
	patientId: PATIENT,
	encounterId: null,
	code,
	value,
	unit,
	status: 'final',
	effectiveAt: NOW,
});

describe('recordObservation', () => {
	it('stores a normal reading and its Ward event, and raises no Alert', async () => {
		const { store, committed } = memoryStore();
		await recordObservation(store, config, reading('72'));

		expect(committed.observations).toHaveLength(1);
		expect(committed.wardEvents.map(([type]) => type)).toEqual(['observation']);
		expect(committed.alerts).toEqual([]);
		expect(committed.outbox).toEqual([]);
	});

	it('raises a critical Alert with its Ward event and its outbox event, in the same transaction', async () => {
		const { store, committed } = memoryStore();
		await recordObservation(store, config, reading('155'));

		expect(committed.alerts).toMatchObject([{ severity: 'critical', code: 'Heart rate', stationId: STATION }]);
		expect(committed.wardEvents.map(([type]) => type)).toEqual(['observation', 'alert.raised']);
		expect(committed.outbox.map((event) => event.type)).toEqual(['monitoring.alert.raised']);
	});

	it('raises an Alert for a warning reading and carries the severity in the Ward event', async () => {
		const { store, committed } = memoryStore();
		await recordObservation(store, config, reading('120'));

		expect(committed.alerts).toMatchObject([{ severity: 'warning' }]);
		expect(committed.wardEvents[0]).toEqual([
			'observation',
			expect.objectContaining({ severity: 'warning', stationId: STATION }),
		]);
	});

	it('gives a code with no Threshold no severity and no Alert', async () => {
		const { store, committed } = memoryStore();
		await recordObservation(store, config, reading('7.1', 'mmol/l', 'Glucose'));

		expect(committed.alerts).toEqual([]);
		expect(committed.wardEvents[0]![1]).not.toHaveProperty('severity');
	});

	it('warns about a unit no Threshold can convert and gives the reading no severity', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		const { store, committed } = memoryStore();
		await recordObservation(store, config, reading('155', 'furlong'));

		expect(warn).toHaveBeenCalledOnce();
		expect(committed.alerts).toEqual([]);
		warn.mockRestore();
	});

	it('commits nothing when a later step of the transaction fails', async () => {
		const { store, committed } = memoryStore();
		const failing: MonitoringStore = {
			...store,
			transaction: (work) =>
				store.transaction((tx) =>
					work({
						...tx,
						raise: async () => {
							throw new Error('outbox down');
						},
					}),
				),
		};

		await expect(recordObservation(failing, config, reading('155'))).rejects.toThrow('outbox down');
		expect(committed.observations).toEqual([]);
		expect(committed.alerts).toEqual([]);
		expect(committed.wardEvents).toEqual([]);
	});
});
