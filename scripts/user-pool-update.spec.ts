import type { UserPoolType } from '@aws-sdk/client-cognito-identity-provider';
import { poolUpdateInput } from './user-pool-update.ts';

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
