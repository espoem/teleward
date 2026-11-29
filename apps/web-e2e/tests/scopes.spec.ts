import {
	AdminAddUserToGroupCommand,
	AdminCreateUserCommand,
	AdminDeleteUserCommand,
	AdminSetUserPasswordCommand,
	CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { expect, test } from '@playwright/test';
import { loadEnv } from '../support/env.ts';
import { scopesOf, signInRequesting } from '../support/hosted-login.ts';

// The pre-token-generation trigger alone decides the SMART scopes. These tests craft the authorize request
// the web app would never send and check that the token still carries only what the role grants.
const { env, accounts } = loadEnv();
const patient = accounts.find((account) => account.role === 'patient')!;
const doctor = accounts.find((account) => account.role === 'doctor')!;
const ALL =
	'openid email teleward/patient/*.read teleward/user/*.read teleward/user/*.write teleward/launch teleward/fhirUser';

test('a patient who asks for user/*.read gets no user/*.read', async () => {
	const scopes = scopesOf(await signInRequesting(patient, ALL));
	expect(scopes).toContain('patient/*.read');
	expect(scopes).not.toContain('user/*.read');
	expect(scopes).not.toContain('user/*.write');
});

test('a patient who asks only for user/*.read gets no SMART scope at all', async () => {
	const scopes = scopesOf(await signInRequesting(patient, 'openid teleward/user/*.read'));
	expect(scopes).not.toContain('user/*.read');
	expect(scopes).not.toContain('patient/*.read');
});

test('a doctor who asks for patient/*.read gets no patient/*.read', async () => {
	const scopes = scopesOf(await signInRequesting(doctor, ALL));
	expect(scopes).toContain('user/*.read');
	expect(scopes).toContain('user/*.write');
	expect(scopes).not.toContain('patient/*.read');
});

test.describe('a user in two role groups', () => {
	const idp = new CognitoIdentityProviderClient({
		region: env.AWS_DEFAULT_REGION,
		endpoint: env.AWS_ENDPOINT_URL,
		credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
	});
	const email = 'doctor-and-patient@teleward.local';
	const password = patient.password;
	const UserPoolId = env.COGNITO_USER_POOL_ID;

	test.beforeAll(async () => {
		await idp.send(new AdminDeleteUserCommand({ UserPoolId, Username: email })).catch(() => undefined);
		await idp.send(
			new AdminCreateUserCommand({
				UserPoolId,
				Username: email,
				MessageAction: 'SUPPRESS',
				UserAttributes: [
					{ Name: 'email', Value: email },
					{ Name: 'email_verified', Value: 'true' },
				],
			}),
		);
		await idp.send(
			new AdminSetUserPasswordCommand({ UserPoolId, Username: email, Password: password, Permanent: true }),
		);
		for (const GroupName of ['doctor', 'patient']) {
			await idp.send(new AdminAddUserToGroupCommand({ UserPoolId, Username: email, GroupName }));
		}
	});

	test.afterAll(async () => {
		await idp.send(new AdminDeleteUserCommand({ UserPoolId, Username: email }));
	});

	test('gets no SMART scope and no escalation to the clinician role', async () => {
		const scopes = scopesOf(await signInRequesting({ email, password, totpSecret: undefined }, ALL));
		expect(scopes).not.toContain('user/*.read');
		expect(scopes).not.toContain('patient/*.read');
		expect(scopes).not.toContain('launch');
	});
});
