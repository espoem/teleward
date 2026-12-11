import {
	AdminInitiateAuthCommand,
	AdminRespondToAuthChallengeCommand,
	CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { expect, test } from '@playwright/test';
import { cognitoClientConfig, loadEnv, type Account } from '../support/env.ts';
import { unusedTotpCode } from '../support/totp.ts';

// Each TOTP code here comes from unusedTotpCode, which may wait up to 30 s for a window no sign-in has spent; a test
// that enrols and then signs in waits twice. Slow triples the 30 s default so the waits fit.
test.slow(true, 'waits for unspent TOTP windows');

// Cognito MFA applies to the Cognito API sign-in (InitiateAuth). floci's hosted login skips it (docs/adr/0003),
// so this test proves the enforcement where floci implements it.
const { env, accounts } = loadEnv();
const idp = new CognitoIdentityProviderClient(cognitoClientConfig(env));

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
			// Never `expect(challenge.AuthenticationResult).toBeUndefined()`: when MFA is off the failure message prints the
			// whole result, three live tokens, into the log of a public repository (review F10).
			expect(challenge.AuthenticationResult === undefined, 'the password alone returned tokens').toBe(true);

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
			const code = await unusedTotpCode(secret);
			expect((await respond(code)).AuthenticationResult?.AccessToken).toBeTruthy();
		});
	} else {
		test(`${account.role} password sign-in needs no second factor`, async () => {
			expect((await signIn(account)).AuthenticationResult?.AccessToken).toBeTruthy();
		});
	}
}
