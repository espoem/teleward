import { DEMO_PATIENT_ID } from '../packages/domain/src/identity/scopes.ts';
import { buildLocalSeedData, DEMO_STATION_ID, seedLocalDatabase } from './local-seed.ts';

describe('local-seed', () => {
	it.each([
		['RDS host', 'postgresql://teleward:pass@teleward-prod.abc123.eu-north-1.rds.amazonaws.com:5432/teleward'],
		['remote host', 'postgresql://teleward:pass@db.teleward.internal:5432/teleward'],
		['redirecting host query parameter', 'postgresql://teleward:pass@localhost:5432/teleward?host=prod-db.internal'],
	])('refuses to seed against %s', async (_name, databaseUrl) => {
		await expect(seedLocalDatabase(databaseUrl, 'sub-patient-1')).rejects.toThrow(/not on this machine|redirects/);
	});

	it('builds deterministic, schema-valid seed data', () => {
		const fixedNow = new Date('2026-12-15T12:07:00.000Z');
		const first = buildLocalSeedData(fixedNow);
		const second = buildLocalSeedData(fixedNow);

		expect(first).toEqual(second);
		expect(first.beds).toHaveLength(4);
		expect(first.beds.every((b) => b.stationId === DEMO_STATION_ID)).toBe(true);
		expect(first.patients).toHaveLength(4);
		expect(first.patients.some((p) => p.id === DEMO_PATIENT_ID)).toBe(true);

		for (const appt of first.appointments) {
			expect(Date.parse(appt.scheduledAt) % 1_800_000).toBe(0);
			expect(appt.arrivedAt !== null).toBe(appt.status === 'arrived');
		}

		for (const alert of first.alerts) {
			expect(['normal', 'warning', 'critical']).toContain(alert.severity);
			expect(alert.acknowledgedBy === null).toBe(alert.acknowledgedAt === null);
		}

		expect(first.waitingRoomEvents).toHaveLength(2);
		expect(first.waitingRoomEvents.map((e) => e.seq)).toEqual([1, 2]);

		expect(first.providers).toHaveLength(2);
		for (const provider of first.providers) {
			expect(provider.ico).toMatch(/^[0-9]{8}$/);
			expect(provider.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
		}
	});
});
