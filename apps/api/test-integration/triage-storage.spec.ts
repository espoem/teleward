import { randomUUID } from 'node:crypto';
import { createDatabase } from '../src/infrastructure/persistence/database.js';
import { assignUrgency } from '../src/scheduling/application/assign-urgency.js';
import {
	ProposalAlreadyAppliedError,
	ProposalRevokedError,
	StaleProposalError,
} from '../src/scheduling/application/errors.js';
import { createSchedulingModule } from '../src/scheduling/module.js';
import { postgresDailyQuota } from '../src/triage/daily-quota.js';
import { startClinicalStack, type ClinicalStack } from './support/clinical-stack.js';

// The storage seams of the triage assistant, below the HTTP route: what the use case refuses under the row lock, and
// what the daily quota does when its housekeeping fails.

let stack: ClinicalStack;
beforeAll(async () => {
	stack = await startClinicalStack();
}, 120_000);
afterAll(async () => {
	await stack?.stop();
});

const actor = { kind: 'clinician', stations: new Set(['icu-1']), subject: 'clinician-1' } as const;

async function seedAppointment(urgency = 3): Promise<string> {
	const patient = await stack.pool.query<{ id: string }>(
		`INSERT INTO clinical_patients (name, birth_date) VALUES ('Eva Novak', '1980-02-02') RETURNING id`,
	);
	const start = new Date(
		Math.ceil((Date.now() + 86_400_000 * 40) / 1_800_000) * 1_800_000 + Math.floor(Math.random() * 1000) * 1_800_000,
	);
	const appointment = await stack.pool.query<{ id: string }>(
		`INSERT INTO scheduling_appointments (patient_id, station_id, scheduled_at, reason, status, arrived_at, triage_urgency)
		 VALUES ($1, 'icu-1', $2, 'Chest pain', 'arrived', now(), $3) RETURNING id`,
		[patient.rows[0]!.id, start, urgency],
	);
	return appointment.rows[0]!.id;
}

const proposal = (urgencyWhenProposed: number) => ({
	id: randomUUID(),
	rationale: 'Chest pain with breathlessness',
	model: 'free/model-one:free',
	approvedBy: 'clinician-1',
	urgencyWhenProposed,
});

describe('assignUrgency under the row lock', () => {
	it('refuses a proposal made against an urgency that has changed, and writes neither the urgency nor an audit row', async () => {
		const { store } = createSchedulingModule(stack.pool);
		const appointmentId = await seedAppointment(2);
		const stale = proposal(3);
		await expect(assignUrgency(store, { actor, appointmentId, urgency: 5, proposal: stale })).rejects.toBeInstanceOf(
			StaleProposalError,
		);
		const row = await stack.pool.query('SELECT triage_urgency FROM scheduling_appointments WHERE id = $1', [
			appointmentId,
		]);
		expect(row.rows).toEqual([{ triage_urgency: 2 }]);
		expect(
			(await stack.pool.query('SELECT 1 FROM triage_urgency_audit WHERE proposal_id = $1', [stale.id])).rowCount,
		).toBe(0);
	});

	it('refuses a proposal that was dismissed, and revoking twice is harmless', async () => {
		const { store } = createSchedulingModule(stack.pool);
		const appointmentId = await seedAppointment(3);
		const dismissed = proposal(3);
		await store.transaction((tx) => tx.revokeProposal(dismissed.id));
		await store.transaction((tx) => tx.revokeProposal(dismissed.id));
		await expect(
			assignUrgency(store, { actor, appointmentId, urgency: 1, proposal: dismissed }),
		).rejects.toBeInstanceOf(ProposalRevokedError);
		const row = await stack.pool.query('SELECT triage_urgency FROM scheduling_appointments WHERE id = $1', [
			appointmentId,
		]);
		expect(row.rows).toEqual([{ triage_urgency: 3 }]);
	});

	it('applies a proposal once: the same proposal after the urgency is back where it was changes nothing', async () => {
		const { store } = createSchedulingModule(stack.pool);
		const appointmentId = await seedAppointment(3);
		const once = proposal(3);
		await assignUrgency(store, { actor, appointmentId, urgency: 1, proposal: once });
		await stack.pool.query('UPDATE scheduling_appointments SET triage_urgency = 3 WHERE id = $1', [appointmentId]);
		await expect(assignUrgency(store, { actor, appointmentId, urgency: 1, proposal: once })).rejects.toBeInstanceOf(
			ProposalAlreadyAppliedError,
		);
		const row = await stack.pool.query('SELECT triage_urgency FROM scheduling_appointments WHERE id = $1', [
			appointmentId,
		]);
		expect(row.rows).toEqual([{ triage_urgency: 3 }]);
	});

	it('applies a proposal made against the urgency in force', async () => {
		const { store } = createSchedulingModule(stack.pool);
		const appointmentId = await seedAppointment(3);
		const fresh = proposal(3);
		const updated = await assignUrgency(store, { actor, appointmentId, urgency: 1, proposal: fresh });
		expect(updated.triageUrgency).toBe(1);
	});
});

describe('the daily quota housekeeping', () => {
	it('still allows the request when the sweep of old days fails, and logs the failure', async () => {
		const db = createDatabase(stack.pool);
		const broken = new Proxy(db, {
			get(target, property, receiver) {
				if (property === 'delete') {
					return () => {
						throw new Error('the sweep broke');
					};
				}
				return Reflect.get(target, property, receiver) as unknown;
			},
		});
		const logged: string[] = [];
		const quota = postgresDailyQuota(broken, 5, (message) => logged.push(message));
		const taken = await quota.take('sweep-user', new Date('2026-12-03T12:00:00Z'));
		expect(taken).toEqual({ allowed: true, used: 1 });
		expect(logged).toEqual(['triage usage prune failed']);
	});

	it('serves the sweep of old days from an index on the day', async () => {
		const indexes = await stack.pool.query<{ indexdef: string }>(
			`SELECT indexdef FROM pg_indexes WHERE tablename = 'triage_daily_usage'`,
		);
		expect(indexes.rows.map((row) => row.indexdef).join('\n')).toMatch(/\(day\)/);
	});
});
