import { handler, PATIENT_ATTRIBUTE, type PreTokenGenerationEvent } from './pre-token-generation.ts';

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

const WITH_APPOINTMENTS = [...ALL, 'teleward/patient/Appointment.*', 'teleward/user/Appointment.*'];
const PATIENT_ID = '0192e5a0-7a00-7000-8000-000000000001';

describe('Appointment scopes', () => {
	it('grants a patient patient/Appointment.* and a clinician user/Appointment.*, never the other', async () => {
		const patient = await scopeOf(event(['patient'], WITH_APPOINTMENTS));
		expect(patient).toContain('patient/Appointment.*');
		expect(patient).not.toContain('user/Appointment.*');
		for (const role of ['doctor', 'nurse']) {
			const clinician = await scopeOf(event([role], WITH_APPOINTMENTS));
			expect(clinician).toContain('user/Appointment.*');
			expect(clinician).not.toContain('patient/Appointment.*');
		}
	});

	it('grants no Appointment scope to a user in several role groups', async () => {
		expect(await scopeOf(event(['doctor', 'patient'], WITH_APPOINTMENTS))).toEqual(['openid', 'email']);
	});
});

function claimsOf(out: PreTokenGenerationEvent): Record<string, unknown> {
	const v1 = out.response['claimsOverrideDetails'] as { claimsToAddOrOverride: Record<string, unknown> } | undefined;
	const v2 = out.response['claimsAndScopeOverrideDetails'] as
		| { accessTokenGeneration: { claimsToAddOrOverride?: Record<string, unknown> } }
		| undefined;
	return v1?.claimsToAddOrOverride ?? v2?.accessTokenGeneration.claimsToAddOrOverride ?? {};
}

const withAttribute = (groups: string[], value: string | undefined, version = '1'): PreTokenGenerationEvent => {
	const base = event(groups, ALL, version);
	return {
		...base,
		request: { ...base.request, userAttributes: value === undefined ? {} : { [PATIENT_ATTRIBUTE]: value } },
	};
};

describe('the patient launch-context claim', () => {
	it('adds `patient` for a patient login with the attribute, in the V1 and the V2 event', async () => {
		expect(claimsOf(await handler(withAttribute(['patient'], PATIENT_ID)))['patient']).toBe(PATIENT_ID);
		expect(claimsOf(await handler(withAttribute(['patient'], PATIENT_ID, '2')))).toEqual({ patient: PATIENT_ID });
	});

	it('adds nothing for a clinician, a user without a role, several roles or no attribute', async () => {
		for (const groups of [['doctor'], ['nurse'], [], ['doctor', 'patient']]) {
			expect(claimsOf(await handler(withAttribute(groups, PATIENT_ID)))['patient']).toBeUndefined();
			expect(claimsOf(await handler(withAttribute(groups, PATIENT_ID, '2')))['patient']).toBeUndefined();
		}
		expect(claimsOf(await handler(withAttribute(['patient'], undefined)))['patient']).toBeUndefined();
	});

	it.each([
		['upper case', PATIENT_ID.toUpperCase()],
		['trailing newline', `${PATIENT_ID}\n`],
		['leading space', ` ${PATIENT_ID}`],
		['too short', PATIENT_ID.slice(0, -1)],
		['too long', `${PATIENT_ID}0`],
		['not hex', PATIENT_ID.replace('0192', 'zzzz')],
		['empty', ''],
		['control character', `${PATIENT_ID.slice(0, 8)}\u0001${PATIENT_ID.slice(9)}`],
	])('adds no claim for an attribute that is not a lower-case UUID (%s)', async (_name, value) => {
		expect(claimsOf(await handler(withAttribute(['patient'], value)))['patient']).toBeUndefined();
	});
});
