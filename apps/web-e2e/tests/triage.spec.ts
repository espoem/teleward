import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { localDatabaseConfig } from '../../../scripts/local-database.ts';
import { loadEnv } from '../support/env.ts';
import { signInThroughHostedLogin } from '../support/sign-in.ts';

// The AI triage assistant through the real stack, against the recorded OpenRouter stub (playwright.config.ts starts
// it and points the api at it): a clinician asks about a waiting patient, reads the streamed answer, and applies the
// proposed urgency. No call leaves the machine.
const { accounts } = loadEnv();
const doctor = accounts.find((account) => account.role === 'doctor')!;
const DATABASE_URL = process.env.DATABASE_URL;
const STATION = 'icu-1';
const SLOT_MS = 30 * 60_000;

async function withDatabase<T>(run: (client: Client) => Promise<T>): Promise<T> {
	if (!DATABASE_URL) throw new Error('DATABASE_URL must point at the database the api uses');
	const client = new Client(localDatabaseConfig(DATABASE_URL));
	await client.connect();
	try {
		return await run(client);
	} finally {
		await client.end();
	}
}

test('a clinician asks the assistant, reads the streamed answer and applies the urgency it proposes', async ({
	page,
}) => {
	const name = `E2E Triage ${randomUUID().slice(0, 8)}`;
	const slot = new Date(
		Math.ceil((Date.now() + (90 + Math.floor(Math.random() * 200)) * 86_400_000) / SLOT_MS) * SLOT_MS,
	);
	const appointmentId = await withDatabase(async (client) => {
		// The database outlives a run: an empty queue makes this test's row the only one.
		await client.query(
			"UPDATE scheduling_appointments SET status = 'cancelled', version = version + 1 WHERE station_id = $1 AND status IN ('proposed', 'booked', 'arrived')",
			[STATION],
		);
		const patient = await client.query(
			'INSERT INTO clinical_patients (name, birth_date) VALUES ($1, $2) RETURNING id',
			[name, '1979-03-03'],
		);
		const appointment = await client.query(
			"INSERT INTO scheduling_appointments (patient_id, station_id, scheduled_at, reason, status, arrived_at) VALUES ($1, $2, $3, 'Chest pain since this morning, short of breath', 'arrived', now()) RETURNING id",
			[patient.rows[0].id, STATION, slot.toISOString()],
		);
		return appointment.rows[0].id as string;
	});

	await signInThroughHostedLogin(page, doctor);
	await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Schedule' }).click();
	const row = page.getByRole('row').filter({ hasText: name });
	await expect(row).toContainText('3 of 5');

	await row.getByRole('button', { name: 'Ask the triage assistant' }).click();
	const panel = page.getByRole('region', { name: `Triage assistant: ${name}` });
	await panel.getByRole('button', { name: 'Ask' }).click();

	// The answer is in a polite live region; the proposal waits for the clinician and nothing is written yet.
	// The proposal is announced politely and takes focus; nothing about it is silent to a screen reader.
	const status = panel.getByRole('status');
	await expect(status).toHaveAttribute('aria-live', 'polite');
	await expect(status).toContainText('The assistant proposes urgency 1 of 5');
	await expect(panel.getByRole('heading', { name: 'Proposed urgency' })).toBeFocused();
	await expect(panel.getByTestId('triage-proposal-value')).toHaveText('1 of 5');
	await expect(panel.getByTestId('triage-proposal-current')).toHaveText('Now: 3 of 5');
	await expect(panel.getByTestId('triage-proposal-direction')).toContainText('More urgent than now');
	await expect(panel.getByText('Proposed an urgency. Waiting for your confirmation.')).toBeVisible();
	expect(
		await withDatabase(
			async (client) =>
				(await client.query('SELECT triage_urgency FROM scheduling_appointments WHERE id = $1', [appointmentId]))
					.rows[0].triage_urgency,
		),
	).toBe(3);

	await panel.getByRole('button', { name: 'Apply urgency' }).click();
	await expect(panel.getByText('Urgency set to 1 of 5.', { exact: true }).first()).toBeVisible();
	// The outcome is announced, and focus is back on the control that asked.
	await expect(status).toContainText('Urgency set to 1 of 5.');
	await expect(panel.getByRole('button', { name: 'Ask' })).toBeFocused();
	await expect(panel.getByTestId('triage-answer')).toContainText('Urgency level 1');
	await expect(panel.getByTestId('triage-answer')).toHaveAttribute('aria-live', 'polite');
	// The write went through Scheduling, which republished the WaitingRoom: the queue row changed with no reload.
	await expect(row.first()).toContainText('1 of 5');
	expect(
		await withDatabase(
			async (client) =>
				(await client.query('SELECT triage_urgency FROM scheduling_appointments WHERE id = $1', [appointmentId]))
					.rows[0].triage_urgency,
		),
	).toBe(1);
	// One audit row says who applied what, from what to what, and which model proposed it.
	const audit = await withDatabase(
		async (client) =>
			(
				await client.query(
					'SELECT old_urgency, new_urgency, model FROM triage_urgency_audit WHERE appointment_id = $1',
					[appointmentId],
				)
			).rows,
	);
	expect(audit).toHaveLength(1);
	expect(audit[0]).toMatchObject({ old_urgency: 3, new_urgency: 1 });
});
