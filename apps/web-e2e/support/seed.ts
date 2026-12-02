import { seedDemoPatient } from '../../../scripts/seed-demo-patient.ts';
import { loadEnv } from './env.ts';

/**
 * Creates the demo Patient and links the seeded patient account to it in the database the api uses, as
 * `pnpm scheduling:seed` does. Idempotent. A patient token reads and books only through this link, so every spec
 * that signs the patient in calls it first instead of relying on the order the files run in.
 */
export async function linkDemoPatient(): Promise<void> {
	const databaseUrl = process.env['DATABASE_URL'];
	if (!databaseUrl) throw new Error('DATABASE_URL must point at the database the api uses');
	await seedDemoPatient(databaseUrl, loadEnv().env.E2E_PATIENT_SUB);
}
