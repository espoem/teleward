import { handler, type PreTokenGenerationEvent } from './pre-token-generation.ts';

const ALL = [
	'openid',
	'email',
	'teleward/patient/*.read',
	'teleward/user/*.read',
	'teleward/user/*.write',
	'teleward/launch',
	'teleward/fhirUser',
];

function event(groups: string[] | null | undefined, scopes: string[] = ALL, version = '1'): PreTokenGenerationEvent {
	return { version, request: { scopes, groupConfiguration: { groupsToOverride: groups } }, response: {} };
}

async function scopeOf(input: PreTokenGenerationEvent): Promise<string[]> {
	const out = await handler(input);
	const override = out.response['claimsOverrideDetails'] as { claimsToAddOrOverride: { scope: string } };
	return override.claimsToAddOrOverride.scope.split(' ').filter(Boolean);
}

describe('pre-token-generation handler (floci V1 event)', () => {
	it('grants a doctor user/*.read but not patient/*.read', async () => {
		expect(await scopeOf(event(['doctor']))).toEqual([
			'openid',
			'email',
			'user/*.read',
			'user/*.write',
			'launch',
			'fhirUser',
		]);
	});

	it('grants a nurse the clinician scopes', async () => {
		expect(await scopeOf(event(['nurse']))).toEqual([
			'openid',
			'email',
			'user/*.read',
			'user/*.write',
			'launch',
			'fhirUser',
		]);
	});

	it('grants a patient patient/*.read even when the request asks for user/*.read', async () => {
		const scopes = await scopeOf(event(['patient']));
		expect(scopes).toContain('patient/*.read');
		expect(scopes).not.toContain('user/*.read');
	});

	it('grants no SMART scope to a user without a group', async () => {
		expect(await scopeOf(event([]))).toEqual(['openid', 'email']);
		expect(await scopeOf(event(null))).toEqual(['openid', 'email']);
	});

	it('grants no SMART scope to a user in several role groups, with no escalation to the highest role', async () => {
		expect(await scopeOf(event(['doctor', 'patient']))).toEqual(['openid', 'email']);
		expect(await scopeOf(event(['patient', 'nurse', 'doctor']))).toEqual(['openid', 'email']);
	});

	it('ignores groups that are not roles', async () => {
		expect(await scopeOf(event(['auditor']))).toEqual(['openid', 'email']);
	});

	it('suppresses unknown, foreign-prefixed and whitespace-variant scopes, even for a role that is granted', async () => {
		const requested = [
			'openid',
			'aws.cognito.signin.user.admin',
			'other/user/*.read',
			'user/*.read ',
			' launch',
			'profile',
		];
		expect(await scopeOf(event(['doctor'], requested))).toEqual(['openid', 'profile']);
	});

	it('grants only what was requested', async () => {
		expect(await scopeOf(event(['doctor'], ['openid', 'teleward/launch']))).toEqual(['openid', 'launch']);
		expect(await scopeOf(event(['doctor'], []))).toEqual([]);
	});
});

async function suppressed(input: PreTokenGenerationEvent): Promise<string[]> {
	const out = await handler(input);
	const details = out.response['claimsAndScopeOverrideDetails'] as {
		accessTokenGeneration: { scopesToSuppress: string[] };
	};
	return details.accessTokenGeneration.scopesToSuppress;
}

describe('pre-token-generation handler (real Cognito V2 event)', () => {
	it('suppresses the clinician scopes for a patient', async () => {
		expect(await suppressed(event(['patient'], ALL, '2'))).toEqual(['teleward/user/*.read', 'teleward/user/*.write']);
	});

	it('suppresses unknown scopes and keeps allowed prefixed ones for a doctor', async () => {
		expect(
			await suppressed(event(['doctor'], [...ALL, 'aws.cognito.signin.user.admin', 'teleward/user/*.read\t'], '2')),
		).toEqual(['teleward/patient/*.read', 'aws.cognito.signin.user.admin', 'teleward/user/*.read\t']);
	});

	it('suppresses every SMART scope for a user in several role groups', async () => {
		expect(await suppressed(event(['doctor', 'patient'], ALL, '2'))).toEqual([
			'teleward/patient/*.read',
			'teleward/user/*.read',
			'teleward/user/*.write',
			'teleward/launch',
			'teleward/fhirUser',
		]);
	});
});
