import type { UpdateUserPoolCommandInput, UserPoolType } from '@aws-sdk/client-cognito-identity-provider';

// Real Cognito resets every setting an UpdateUserPool call leaves out (the password policy, the verified-attribute
// list, the e-mail configuration, ...). So an update restates the pool as DescribeUserPool returned it and changes
// only the pre-token-generation trigger.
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
] as const satisfies readonly (keyof UserPoolType & keyof UpdateUserPoolCommandInput)[];

/**
 * The full UpdateUserPool input for `current` with the pre-token trigger set to `preTokenArn`, or removed when it is
 * undefined. Every other Lambda trigger of the pool is kept.
 */
export function poolUpdateInput(
	poolId: string,
	current: UserPoolType,
	preTokenArn: string | undefined,
): UpdateUserPoolCommandInput {
	const restated = Object.fromEntries(
		RESTATED.filter((key) => current[key] !== undefined).map((key) => [key, current[key]]),
	);
	const { PreTokenGeneration: _replaced, ...otherTriggers } = current.LambdaConfig ?? {};
	return {
		...restated,
		UserPoolId: poolId,
		...(current.Name ? { PoolName: current.Name } : {}),
		LambdaConfig: preTokenArn ? { ...otherTriggers, PreTokenGeneration: preTokenArn } : otherTriggers,
	};
}
