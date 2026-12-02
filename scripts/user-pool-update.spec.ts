import type { UpdateUserPoolCommandInput, UserPoolType } from '@aws-sdk/client-cognito-identity-provider';
import { hasPreTokenTrigger, poolUpdateInput } from './user-pool-update.ts';

const current: UserPoolType = {
	Id: 'eu-north-1_x',
	Name: 'teleward-local',
	MfaConfiguration: 'OPTIONAL',
	AutoVerifiedAttributes: ['email'],
	UsernameAttributes: ['email'],
	Policies: { PasswordPolicy: { MinimumLength: 12, RequireSymbols: false } },
	AccountRecoverySetting: { RecoveryMechanisms: [{ Priority: 1, Name: 'verified_email' }] },
	DeletionProtection: 'ACTIVE',
	UserPoolTags: { env: 'local' },
	LambdaConfig: {
		PostConfirmation: 'arn:post',
		PreTokenGeneration: 'arn:old',
		PreTokenGenerationConfig: { LambdaArn: 'arn:old', LambdaVersion: 'V1_0' },
	},
	AdminCreateUserConfig: { AllowAdminCreateUserOnly: true, UnusedAccountValidityDays: 7 },
};

describe('poolUpdateInput', () => {
	it('restates the settings real Cognito would reset', () => {
		expect(poolUpdateInput('eu-north-1_x', current, 'arn:new')).toMatchObject({
			UserPoolId: 'eu-north-1_x',
			PoolName: 'teleward-local',
			MfaConfiguration: 'OPTIONAL',
			AutoVerifiedAttributes: ['email'],
			Policies: { PasswordPolicy: { MinimumLength: 12, RequireSymbols: false } },
			AccountRecoverySetting: current.AccountRecoverySetting,
			DeletionProtection: 'ACTIVE',
			UserPoolTags: { env: 'local' },
		});
	});

	it('sets only the pre-token trigger and keeps the other triggers', () => {
		expect(poolUpdateInput('p', current, 'arn:new').LambdaConfig).toEqual({
			PostConfirmation: 'arn:post',
			PreTokenGeneration: 'arn:new',
		});
	});

	it('detaches only the pre-token trigger, in both of its spellings', () => {
		expect(poolUpdateInput('p', current, undefined).LambdaConfig).toEqual({ PostConfirmation: 'arn:post' });
	});

	it('does not send the retired UnusedAccountValidityDays back, and keeps the rest of AdminCreateUserConfig', () => {
		expect(poolUpdateInput('p', current, 'arn:new').AdminCreateUserConfig).toEqual({ AllowAdminCreateUserOnly: true });
	});

	it('sends no setting the pool does not have', () => {
		const input = poolUpdateInput('p', { Id: 'p' }, undefined);
		expect(input).toEqual({ UserPoolId: 'p', LambdaConfig: {} });
		expect(Object.keys(input)).not.toContain('Policies');
	});
});

// Every field that DescribeUserPool returns and UpdateUserPool accepts. Typed from the SDK, so a field a later SDK
// version adds to both is a type error here until it is listed (and then restated by `poolUpdateInput`).
type Shared = keyof UserPoolType & keyof UpdateUserPoolCommandInput;
const everySharedField: Required<Pick<UserPoolType, Shared>> = {
	Policies: { PasswordPolicy: { MinimumLength: 12 } },
	DeletionProtection: 'ACTIVE',
	LambdaConfig: { PostConfirmation: 'arn:post' },
	AutoVerifiedAttributes: ['email'],
	SmsVerificationMessage: 'Your code is {####}',
	EmailVerificationMessage: 'Your code is {####}',
	EmailVerificationSubject: 'Your code',
	VerificationMessageTemplate: { DefaultEmailOption: 'CONFIRM_WITH_CODE' },
	SmsAuthenticationMessage: 'Your code is {####}',
	UserAttributeUpdateSettings: { AttributesRequireVerificationBeforeUpdate: ['email'] },
	MfaConfiguration: 'OPTIONAL',
	DeviceConfiguration: { ChallengeRequiredOnNewDevice: true },
	EmailConfiguration: { EmailSendingAccount: 'COGNITO_DEFAULT' },
	SmsConfiguration: { SnsCallerArn: 'arn:aws:iam::000000000000:role/sms' },
	UserPoolTags: { env: 'local' },
	AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
	UserPoolAddOns: { AdvancedSecurityMode: 'OFF' },
	DcrConfiguration: { EnableStatus: 'Disabled' },
	AccountRecoverySetting: { RecoveryMechanisms: [{ Priority: 1, Name: 'verified_email' }] },
	UserPoolTier: 'ESSENTIALS',
	KeyConfiguration: { KeyType: 'CUSTOMER_MANAGED_KEY', KmsKeyArn: 'arn:aws:kms:eu-north-1:000000000000:key/x' },
	IssuerConfiguration: { Type: 'UPDATED' },
	AcrConfiguration: { 'urn:custom:acr': { AcrValue: 'urn:custom:acr' } },
};

describe('poolUpdateInput and the SDK', () => {
	it('passes through every UpdateUserPool field that DescribeUserPool returns, changing only the trigger', () => {
		const input = poolUpdateInput('p', { Id: 'p', Name: 'n', ...everySharedField }, 'arn:new');
		const { LambdaConfig: _trigger, ...expected } = everySharedField;
		expect(input).toMatchObject(expected);
		expect(Object.keys(input).toSorted()).toEqual(
			[...Object.keys(everySharedField), 'PoolName', 'UserPoolId'].toSorted(),
		);
		expect(input.LambdaConfig).toEqual({ PostConfirmation: 'arn:post', PreTokenGeneration: 'arn:new' });
	});

	it.each(['KeyConfiguration', 'IssuerConfiguration', 'AcrConfiguration', 'DcrConfiguration'] as const)(
		'restates %s, which real Cognito resets when an update leaves it out',
		(field) => {
			expect(poolUpdateInput('p', { Id: 'p', [field]: everySharedField[field] }, undefined)[field]).toEqual(
				everySharedField[field],
			);
		},
	);
});

describe('hasPreTokenTrigger', () => {
	it('is true only while the pool runs this trigger, so a run killed while it was detached is found', () => {
		const attached = poolUpdateInput('p', current, 'arn:new');
		expect(hasPreTokenTrigger({ Id: 'p', LambdaConfig: attached.LambdaConfig }, 'arn:new')).toBe(true);
		const detached = poolUpdateInput('p', current, undefined);
		expect(hasPreTokenTrigger({ Id: 'p', LambdaConfig: detached.LambdaConfig }, 'arn:new')).toBe(false);
		expect(hasPreTokenTrigger({ Id: 'p' }, 'arn:new')).toBe(false);
		expect(hasPreTokenTrigger(current, 'arn:new')).toBe(false);
	});
});
