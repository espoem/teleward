// Seeds the demo Patient the seeded patient account is linked to (`custom:patient_id`): `pnpm scheduling:seed`.
// Idempotent: running it twice leaves one row. It refuses a database that is not on this machine. The api must have
// migrated the database first (`AUTO_MIGRATE=true`, or `pnpm nx run api:migrate`).
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { DEMO_PATIENT_ID } from '../packages/domain/src/identity/scopes.ts';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function assertLocalDatabase(databaseUrl: string): void {
	let host: string;
	try {
		host = new URL(databaseUrl).hostname;
	} catch {
		throw new Error('DATABASE_URL is not a URL.');
	}
	if (!LOCAL_HOSTS.has(host)) throw new Error('Refusing to seed a database that is not on this machine.');
}

/** Inserts the demo Patient when it is missing. Returns true when it created the row. */
export async function seedDemoPatient(databaseUrl: string): Promise<boolean> {
	assertLocalDatabase(databaseUrl);
	const client = new Client({ connectionString: databaseUrl });
	await client.connect();
	try {
		const result = await client.query(
			"INSERT INTO clinical_patients (id, name, birth_date) VALUES ($1, 'Demo Patient', '1990-01-01') ON CONFLICT (id) DO NOTHING",
			[DEMO_PATIENT_ID],
		);
		return result.rowCount === 1;
	} finally {
		await client.end();
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const databaseUrl = process.env['DATABASE_URL'];
	if (!databaseUrl) throw new Error('Set DATABASE_URL (mise sets it for the local PostgreSQL).');
	const created = await seedDemoPatient(databaseUrl);
	console.log(created ? 'Seeded the demo Patient.' : 'The demo Patient is already there.');
}
