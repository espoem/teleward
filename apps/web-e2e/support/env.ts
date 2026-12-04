import * as z from 'zod/mini';

const nonEmpty = z.string().check(z.minLength(1));

/** Settings written by `pnpm identity:bootstrap` into the git-ignored `.env.local`. */
const Env = z.object({
	// Unset against a real account (E2E_REMOTE=1): the SDK then uses the regional endpoint.
	AWS_ENDPOINT_URL: z.optional(z.url()),
	AWS_DEFAULT_REGION: nonEmpty,
	COGNITO_USER_POOL_ID: nonEmpty,
	COGNITO_CLIENT_ID: nonEmpty,
	COGNITO_TEST_CLIENT_ID: nonEmpty,
	VITE_COGNITO_AUTHORIZATION_ENDPOINT: z.url(),
	VITE_COGNITO_TOKEN_ENDPOINT: z.url(),
	E2E_DOCTOR_EMAIL: z.email(),
	E2E_DOCTOR_PASSWORD: nonEmpty,
	E2E_DOCTOR_TOTP_SECRET: nonEmpty,
	E2E_NURSE_EMAIL: z.email(),
	E2E_NURSE_PASSWORD: nonEmpty,
	E2E_NURSE_TOTP_SECRET: nonEmpty,
	E2E_PATIENT_EMAIL: z.email(),
	E2E_PATIENT_PASSWORD: nonEmpty,
	/** Every seeded user is enrolled; the bootstrap writes the patient's secret too. */
	E2E_PATIENT_TOTP_SECRET: z.optional(nonEmpty),
	/** The patient's Cognito `sub`; `scheduling:seed` links it to the demo Patient in the api's database. */
	E2E_PATIENT_SUB: nonEmpty,
});

/** The api under test. `E2E_API_URL` moves it when port 3000 belongs to another process; Playwright starts the api there. */
export const apiUrl = process.env['E2E_API_URL'] ?? 'http://localhost:3000';

type Role = 'doctor' | 'nurse' | 'patient';

export interface Account {
	role: Role;
	email: string;
	password: string;
	/** Base32 TOTP secret of the enrolled device (all seeded users have one). */
	totpSecret: string | undefined;
}

/** `E2E_REMOTE=1` runs the Cognito subset against a deployed stack (docs/runbooks/production.md): no local servers. */
export const remote = process.env['E2E_REMOTE'] === '1';

/** The Cognito client: floci takes any credentials; a real pool needs the default provider chain. */
export function cognitoClientConfig(env: { AWS_DEFAULT_REGION: string; AWS_ENDPOINT_URL?: string | undefined }) {
	return {
		region: env.AWS_DEFAULT_REGION,
		...(env.AWS_ENDPOINT_URL ? { endpoint: env.AWS_ENDPOINT_URL } : {}),
		...(remote ? {} : { credentials: { accessKeyId: 'test', secretAccessKey: 'test' } }),
	};
}

export function loadEnv() {
	try {
		process.loadEnvFile(new URL('../../../.env.local', import.meta.url));
	} catch {
		// The variables may come from the process environment instead (CI exports none; local runs use the file).
	}
	const env = z.parse(Env, process.env);
	const accounts: Account[] = [
		{
			role: 'doctor',
			email: env.E2E_DOCTOR_EMAIL,
			password: env.E2E_DOCTOR_PASSWORD,
			totpSecret: env.E2E_DOCTOR_TOTP_SECRET,
		},
		{
			role: 'nurse',
			email: env.E2E_NURSE_EMAIL,
			password: env.E2E_NURSE_PASSWORD,
			totpSecret: env.E2E_NURSE_TOTP_SECRET,
		},
		{
			role: 'patient',
			email: env.E2E_PATIENT_EMAIL,
			password: env.E2E_PATIENT_PASSWORD,
			totpSecret: env.E2E_PATIENT_TOTP_SECRET,
		},
	];
	return { env, accounts };
}
