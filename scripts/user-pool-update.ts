import type { UpdateUserPoolCommandInput, UserPoolType } from '@aws-sdk/client-cognito-identity-provider';

// Real Cognito resets every setting an UpdateUserPool call leaves out (the password policy, the verified-attribute
// list, the e-mail configuration, the key, issuer and ACR configurations, ...). So an update restates every field that
// DescribeUserPool returns and UpdateUserPool accepts, and changes only the pre-token-generation trigger. The unit test
// checks the list against the SDK's own types, so a field a later SDK adds fails the typecheck until it is restated here.
export const RESTATED = [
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

/**
 * The pre-token-generation Lambda and the event version it runs. V1_0 is the legacy `PreTokenGeneration` ARN (floci,
 * and local pools); V2_0 and later exist only as `PreTokenGenerationConfig`, and are what the CDK pool uses because
 * `scopesToSuppress` needs them.
 */
export interface PreTokenTrigger {
	arn: string;
	version: 'V1_0' | 'V2_0' | 'V3_0';
}

/** The trigger a pool runs now, or undefined when it has none. */
export function currentPreTokenTrigger(current: UserPoolType): PreTokenTrigger | undefined {
	const config = current.LambdaConfig?.PreTokenGenerationConfig;
	if (config?.LambdaArn) return { arn: config.LambdaArn, version: config.LambdaVersion ?? 'V1_0' };
	const legacy = current.LambdaConfig?.PreTokenGeneration;
	return legacy ? { arn: legacy, version: 'V1_0' } : undefined;
}

/** Whether the pool runs exactly `trigger`: a pool without it issues unfiltered scopes. */
export const hasPreTokenTrigger = (current: UserPoolType, trigger: PreTokenTrigger): boolean => {
	const running = currentPreTokenTrigger(current);
	return running?.arn === trigger.arn && running.version === trigger.version;
};

/**
 * The full UpdateUserPool input for `current` with the pre-token trigger set to `trigger`, or removed when it is
 * undefined. Every other Lambda trigger of the pool is kept. Two details for real Cognito:
 * - a V1_0 trigger exists as the legacy `PreTokenGeneration` ARN and as `PreTokenGenerationConfig`, and Cognito wants
 *   them identical, so the update replaces both with the one ARN (or drops both); a later version is written as
 *   `PreTokenGenerationConfig` alone;
 * - DescribeUserPool returns the retired `UnusedAccountValidityDays`, which must not be sent back next to the
 *   password policy's `TemporaryPasswordValidityDays`.
 */
export function poolUpdateInput(
	poolId: string,
	current: UserPoolType,
	trigger: PreTokenTrigger | undefined,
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
	const lambdaConfig = !trigger
		? otherTriggers
		: trigger.version === 'V1_0'
			? { ...otherTriggers, PreTokenGeneration: trigger.arn }
			: {
					...otherTriggers,
					PreTokenGenerationConfig: { LambdaArn: trigger.arn, LambdaVersion: trigger.version },
				};
	return {
		...restated,
		...(current.AdminCreateUserConfig ? { AdminCreateUserConfig: adminCreateUser } : {}),
		UserPoolId: poolId,
		...(current.Name ? { PoolName: current.Name } : {}),
		LambdaConfig: lambdaConfig,
	};
}
