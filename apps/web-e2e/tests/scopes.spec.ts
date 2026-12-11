import {
	AdminAddUserToGroupCommand,
	AdminCreateUserCommand,
	AdminDeleteUserCommand,
	AdminSetUserPasswordCommand,
	CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { expect, test } from '@playwright/test';
import { apiUrl, cognitoClientConfig, loadEnv, remote } from '../support/env.ts';
import { afterPassword, rawScopeClaim, scopesOf, signInRequesting } from '../support/hosted-login.ts';
import { enrollTotpOnFirstSignIn } from '../support/totp-enrol.ts';

// Each TOTP code here comes from unusedTotpCode, which may wait up to 30 s for a window no sign-in has spent; a test
// that enrols and then signs in waits twice. Slow triples the 30 s default so the waits fit.
test.slow(true, 'waits for unspent TOTP windows');

// The pre-token-generation trigger alone decides the SMART scopes. These tests craft the authorize request
// the web app would never send and check that the token still carries only what the role grants.
const { env, accounts } = loadEnv();
const patient = accounts.find((account) => account.role === 'patient')!;
const doctor = accounts.find((account) => account.role === 'doctor')!;
const ALL =
	'openid email teleward/patient.*.read teleward/user.*.read teleward/user.*.write teleward/launch teleward/fhirUser';

test('a patient who asks for user/*.read gets no user/*.read', async () => {
	const scopes = scopesOf(await signInRequesting(patient, ALL));
	expect(scopes).toContain('patient/*.read');
	expect(scopes).not.toContain('user/*.read');
	expect(scopes).not.toContain('user/*.write');
});

test('a patient who asks only for user/*.read gets no SMART scope at all', async () => {
	const scopes = scopesOf(await signInRequesting(patient, 'openid teleward/user.*.read'));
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
	const idp = new CognitoIdentityProviderClient(cognitoClientConfig(env));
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
		// A pool with MFA required holds a user without a device at the hosted login, so give this one a device first.
		const totpSecret = remote
			? await enrollTotpOnFirstSignIn(idp, {
					poolId: UserPoolId,
					clientId: env.COGNITO_TEST_CLIENT_ID,
					email,
					password,
				})
			: undefined;
		const scopes = scopesOf(await signInRequesting({ email, password, totpSecret }, ALL));
		expect(scopes).not.toContain('user/*.read');
		expect(scopes).not.toContain('patient/*.read');
		expect(scopes).not.toContain('launch');
	});
});

// On a deployed stack: real Cognito must hold a clinician at the hosted login until the TOTP code is given.
test.describe('the hosted login on a deployed pool', () => {
	test.skip(!remote, 'floci never asks for a second factor (docs/adr/0003)');

	for (const account of accounts.filter((candidate) => candidate.totpSecret)) {
		test(`${account.role}: a correct password alone hands out no authorization code, and asks for the TOTP code`, async () => {
			const step = await afterPassword(account, 'openid teleward/user.*.read');
			expect(step.code).toBeUndefined();
			expect(step.asksForCode).toBe(true);
			// A wrong code sends the browser back to the code form, not to the callback.
			const wrong = (await step.submitCode('000000')).headers.get('location') ?? '';
			expect(wrong).not.toContain('code=');
			expect(wrong).toContain('/mfa');
		});
	}
});

// The deployed api against real tokens: the issuer, the client id, the key set and the `teleward/` scope prefix, none
// of which floci exercises the same way. The api reads `scope`, maps `teleward/user.*.read` back to `user/*.read`.
test.describe('the api behind real Cognito tokens', () => {
	test.skip(!remote, 'needs a deployed api (E2E_REMOTE=1, E2E_API_URL)');

	test('a doctor token with the prefixed scope reads /fhir/Patient', async ({ request }) => {
		const token = await signInRequesting(doctor, 'openid teleward/user.*.read');
		expect(rawScopeClaim(token).split(' ')).toContain('teleward/user.*.read');
		const response = await request.get(`${apiUrl}/fhir/Patient`, { headers: { authorization: `Bearer ${token}` } });
		expect(response.status()).toBe(200);
	});

	test('a patient token that asked only for user/*.read has no SMART scope and is refused', async ({ request }) => {
		const token = await signInRequesting(patient, 'openid teleward/user.*.read');
		const response = await request.get(`${apiUrl}/fhir/Patient`, { headers: { authorization: `Bearer ${token}` } });
		expect(response.status()).toBe(403);
	});

	test('a request without a token, and one with a token of another issuer, are refused', async ({ request }) => {
		expect((await request.get(`${apiUrl}/fhir/Patient`)).status()).toBe(401);
		const forged = [
			Buffer.from('{"alg":"none"}').toString('base64url'),
			Buffer.from('{"iss":"https://example.invalid","scope":"teleward/user.*.read"}').toString('base64url'),
			'',
		].join('.');
		expect(
			(await request.get(`${apiUrl}/fhir/Patient`, { headers: { authorization: `Bearer ${forged}` } })).status(),
		).toBe(401);
	});
});
