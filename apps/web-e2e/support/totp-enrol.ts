import {
	AdminInitiateAuthCommand,
	AdminRespondToAuthChallengeCommand,
	AdminSetUserMFAPreferenceCommand,
	AssociateSoftwareTokenCommand,
	VerifySoftwareTokenCommand,
	type CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { unusedTotpCode } from './totp.ts';

/**
 * Gives a user without a TOTP device one, through the MFA_SETUP challenge a pool with MFA required answers a first
 * password sign-in with. Returns the base32 secret. The test client allows admin password auth and has no OAuth.
 */
export async function enrollTotpOnFirstSignIn(
	idp: CognitoIdentityProviderClient,
	user: { poolId: string; clientId: string; email: string; password: string },
): Promise<string> {
	const challenge = await idp.send(
		new AdminInitiateAuthCommand({
			UserPoolId: user.poolId,
			ClientId: user.clientId,
			AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
			AuthParameters: { USERNAME: user.email, PASSWORD: user.password },
		}),
	);
	if (challenge.ChallengeName !== 'MFA_SETUP' || !challenge.Session)
		throw new Error(`Expected the MFA_SETUP challenge, got ${challenge.ChallengeName ?? 'none'}`);
	const associated = await idp.send(new AssociateSoftwareTokenCommand({ Session: challenge.Session }));
	if (!associated.SecretCode) throw new Error('Cognito returned no TOTP secret');
	const verified = await idp.send(
		new VerifySoftwareTokenCommand({
			Session: associated.Session ?? '',
			UserCode: await unusedTotpCode(associated.SecretCode),
			FriendlyDeviceName: 'teleward-e2e',
		}),
	);
	await idp.send(
		new AdminRespondToAuthChallengeCommand({
			UserPoolId: user.poolId,
			ClientId: user.clientId,
			ChallengeName: 'MFA_SETUP',
			Session: verified.Session ?? '',
			ChallengeResponses: { USERNAME: user.email },
		}),
	);
	await idp.send(
		new AdminSetUserMFAPreferenceCommand({
			UserPoolId: user.poolId,
			Username: user.email,
			SoftwareTokenMfaSettings: { Enabled: true, PreferredMfa: true },
		}),
	);
	return associated.SecretCode;
}
