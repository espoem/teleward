import type { UpdateUserPoolCommandInput, UserPoolType } from '@aws-sdk/client-cognito-identity-provider';

// Real Cognito resets every setting an UpdateUserPool call leaves out (the password policy, the verified-attribute
// list, the e-mail configuration, the key, issuer and ACR configurations, ...). So an update restates every field that
// DescribeUserPool returns and UpdateUserPool accepts, and changes only the pre-token-generation trigger. The unit test
// checks the list against the SDK's own types, so a field a later SDK adds fails the typecheck until it is restated here.
const RESTATED = [
	'Policies',
	'DeletionProtection',
	'AutoVerifiedAttributes',
	'SmsVerificationMessage',
	'EmailVerificationMessage',
	'EmailVerificationSubject',
	'VerificationMessageTemplate',
	'SmsAuthenticationMessage',
	'UserAttributeUpdateSettings',
	'MfaConfiguration',
	'DeviceConfiguration',
	'EmailConfiguration',
	'SmsConfiguration',
	'UserPoolTags',
	'AdminCreateUserConfig',
	'UserPoolAddOns',
	'AccountRecoverySetting',
	'UserPoolTier',
	'DcrConfiguration',
	'KeyConfiguration',
	'IssuerConfiguration',
	'AcrConfiguration',
] as const satisfies readonly (keyof UserPoolType & keyof UpdateUserPoolCommandInput)[];

/** Whether the pool runs the pre-token-generation trigger `preTokenArn`: a pool without it issues unfiltered scopes. */
export const hasPreTokenTrigger = (current: UserPoolType, preTokenArn: string): boolean =>
	current.LambdaConfig?.PreTokenGeneration === preTokenArn;

/**
 * The full UpdateUserPool input for `current` with the pre-token trigger set to `preTokenArn`, or removed when it is
 * undefined. Every other Lambda trigger of the pool is kept. Two details for real Cognito:
 * - the trigger exists as the legacy `PreTokenGeneration` ARN and as `PreTokenGenerationConfig`, and Cognito wants them
 *   identical, so the update replaces both with the one ARN (or drops both);
 * - DescribeUserPool returns the retired `UnusedAccountValidityDays`, which must not be sent back next to the
 *   password policy's `TemporaryPasswordValidityDays`.
 */
export function poolUpdateInput(
	poolId: string,
	current: UserPoolType,
	preTokenArn: string | undefined,
): UpdateUserPoolCommandInput {
	const restated = Object.fromEntries(
		RESTATED.filter((key) => current[key] !== undefined).map((key) => [key, current[key]]),
	);
	const {
		PreTokenGeneration: _legacy,
		PreTokenGenerationConfig: _config,
		...otherTriggers
	} = current.LambdaConfig ?? {};
	const { UnusedAccountValidityDays: _retired, ...adminCreateUser } = current.AdminCreateUserConfig ?? {};
	return {
		...restated,
		...(current.AdminCreateUserConfig ? { AdminCreateUserConfig: adminCreateUser } : {}),
		UserPoolId: poolId,
		...(current.Name ? { PoolName: current.Name } : {}),
		LambdaConfig: preTokenArn ? { ...otherTriggers, PreTokenGeneration: preTokenArn } : otherTriggers,
	};
}
