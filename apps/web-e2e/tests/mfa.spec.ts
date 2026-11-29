import {
	AdminInitiateAuthCommand,
	AdminRespondToAuthChallengeCommand,
	CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { expect, test } from '@playwright/test';
import { TOTP, Secret } from 'otpauth';
import { loadEnv, type Account } from '../support/env.ts';

// Cognito MFA applies to the Cognito API sign-in (InitiateAuth). floci's hosted login skips it (docs/adr/0003),
// so this test proves the enforcement where floci implements it.
const { env, accounts } = loadEnv();
const idp = new CognitoIdentityProviderClient({
	region: env.AWS_DEFAULT_REGION,
	endpoint: env.AWS_ENDPOINT_URL,
	credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
});

const signIn = (account: Account) =>
	idp.send(
		new AdminInitiateAuthCommand({
			UserPoolId: env.COGNITO_USER_POOL_ID,
			ClientId: env.COGNITO_TEST_CLIENT_ID,
			AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
			AuthParameters: { USERNAME: account.email, PASSWORD: account.password },
		}),
	);

for (const account of accounts) {
	if (account.totpSecret) {
		const secret = account.totpSecret;
		test(`${account.role} password sign-in is held for a TOTP code`, async () => {
			const challenge = await signIn(account);
			expect(challenge.ChallengeName).toBe('SOFTWARE_TOKEN_MFA');
			expect(challenge.AuthenticationResult).toBeUndefined();

			const respond = (code: string) =>
				idp.send(
					new AdminRespondToAuthChallengeCommand({
						UserPoolId: env.COGNITO_USER_POOL_ID,
						ClientId: env.COGNITO_TEST_CLIENT_ID,
						ChallengeName: 'SOFTWARE_TOKEN_MFA',
						Session: challenge.Session,
						ChallengeResponses: { USERNAME: account.email, SOFTWARE_TOKEN_MFA_CODE: code },
					}),
				);
			await expect(respond('000000')).rejects.toMatchObject({ name: 'CodeMismatchException' });
			const code = new TOTP({ secret: Secret.fromBase32(secret) }).generate();
			expect((await respond(code)).AuthenticationResult?.AccessToken).toBeTruthy();
		});
	} else {
		test(`${account.role} password sign-in needs no second factor`, async () => {
			expect((await signIn(account)).AuthenticationResult?.AccessToken).toBeTruthy();
		});
	}
}
