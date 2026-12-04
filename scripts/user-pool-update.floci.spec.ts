// Runs only against a local floci (the bootstrap in CI sends the same update to floci on every run):
// `FLOCI_ENDPOINT=http://localhost:4566 pnpm -C scripts exec vitest run user-pool-update.floci`.
import * as cognito from '@aws-sdk/client-cognito-identity-provider';
import { assertLocalEndpoint } from './endpoint-guard.ts';
import { poolUpdateInput } from './user-pool-update.ts';

const endpoint = process.env['FLOCI_ENDPOINT'];

describe.skipIf(!endpoint)('poolUpdateInput against floci', () => {
	const idp = new cognito.CognitoIdentityProviderClient({
		region: 'eu-north-1',
		endpoint: endpoint ?? '',
		credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
	});
	let poolId = '';

	beforeAll(async () => {
		assertLocalEndpoint(endpoint ?? '', false);
		const created = await idp.send(
			new cognito.CreateUserPoolCommand({
				PoolName: `update-test-${crypto.randomUUID()}`,
				UsernameAttributes: ['email'],
				AutoVerifiedAttributes: ['email'],
				MfaConfiguration: 'OPTIONAL',
				Policies: { PasswordPolicy: { MinimumLength: 11, RequireSymbols: false } },
			}),
		);
		poolId = created.UserPool?.Id ?? '';
	});
	afterAll(async () => {
		if (poolId) await idp.send(new cognito.DeleteUserPoolCommand({ UserPoolId: poolId }));
	});

	const describePool = async () =>
		(await idp.send(new cognito.DescribeUserPoolCommand({ UserPoolId: poolId }))).UserPool ?? {};

	it('is accepted, sets the trigger, and leaves the password policy and the verified attributes alone', async () => {
		const arn = 'arn:aws:lambda:eu-north-1:000000000000:function:teleward-pre-token';
		await idp.send(
			new cognito.UpdateUserPoolCommand(poolUpdateInput(poolId, await describePool(), { arn, version: 'V1_0' })),
		);
		const after = await describePool();
		expect(after.LambdaConfig?.PreTokenGeneration).toBe(arn);
		expect(after.Policies?.PasswordPolicy).toMatchObject({ MinimumLength: 11, RequireSymbols: false });
		expect(after.AutoVerifiedAttributes).toEqual(['email']);
		expect(after.MfaConfiguration).toBe('OPTIONAL');
	});

	it('detaches the trigger and still leaves those settings alone', async () => {
		await idp.send(new cognito.UpdateUserPoolCommand(poolUpdateInput(poolId, await describePool(), undefined)));
		const after = await describePool();
		expect(after.LambdaConfig?.PreTokenGeneration).toBeUndefined();
		expect(after.Policies?.PasswordPolicy).toMatchObject({ MinimumLength: 11 });
		expect(after.AutoVerifiedAttributes).toEqual(['email']);
	});
});
