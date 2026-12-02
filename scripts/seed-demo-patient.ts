// Seeds the demo Patient and links the seeded patient account to it: `pnpm scheduling:seed`. The link is the api's
// own `sub` to Patient mapping (`identity_patient_links`); nothing in the access token names a Patient.
// Idempotent: running it twice leaves one Patient and one link. It refuses a database that is not on this machine.
// The api must have migrated the database first (`AUTO_MIGRATE=true`, or `pnpm nx run api:migrate`), and
// `pnpm identity:bootstrap` must have written `E2E_PATIENT_SUB` into `.env.local`.
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { DEMO_PATIENT_ID } from '../packages/domain/src/identity/scopes.ts';
import { localDatabaseConfig } from './local-database.ts';

export { DEMO_PATIENT_ID };

/** Inserts the demo Patient when it is missing and points the link at `patientSubject`. True when it created the Patient. */
export async function seedDemoPatient(databaseUrl: string, patientSubject: string): Promise<boolean> {
	const client = new Client(localDatabaseConfig(databaseUrl));
	await client.connect();
	try {
		await client.query('BEGIN');
		const result = await client.query(
			"INSERT INTO clinical_patients (id, name, birth_date) VALUES ($1, 'Demo Patient', '1990-01-01') ON CONFLICT (id) DO NOTHING",
			[DEMO_PATIENT_ID],
		);
		// A rerun of the bootstrap creates a new pool, so the account's `sub` changes: the one link follows it.
		await client.query(
			'INSERT INTO identity_patient_links (subject, patient_id) VALUES ($1, $2) ON CONFLICT (patient_id) DO UPDATE SET subject = excluded.subject',
			[patientSubject, DEMO_PATIENT_ID],
		);
		await client.query('COMMIT');
		return result.rowCount === 1;
	} catch (error) {
		await client.query('ROLLBACK');
		throw error;
	} finally {
		await client.end();
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	try {
		process.loadEnvFile(new URL('../.env.local', import.meta.url));
	} catch {
		// The variables may come from the process environment instead.
	}
	const databaseUrl = process.env['DATABASE_URL'];
	if (!databaseUrl) throw new Error('Set DATABASE_URL (mise sets it for the local PostgreSQL).');
	const patientSubject = process.env['E2E_PATIENT_SUB'];
	if (!patientSubject)
		throw new Error('Set E2E_PATIENT_SUB: run `pnpm identity:bootstrap` first, it writes .env.local.');
	const created = await seedDemoPatient(databaseUrl, patientSubject);
	console.log(
		created
			? 'Seeded the demo Patient and linked the patient account.'
			: 'The demo Patient is already there; the link is current.',
	);
}
