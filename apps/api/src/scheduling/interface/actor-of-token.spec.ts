import type { VerifiedAccessToken } from '@teleward/identity';
import { actorOf, CLINICIAN_APPOINTMENT_SCOPE, PATIENT_APPOINTMENT_SCOPE } from './actor-of-token.js';

const patientId = '0192e5a0-7a00-7000-8000-000000000001';
const token = (scopes: string[], extra: Partial<VerifiedAccessToken> = {}): VerifiedAccessToken =>
	({ scopes: new Set(scopes), stations: new Set<string>(), subject: 'sub-1', ...extra }) as VerifiedAccessToken;

describe('actorOf', () => {
	it.each([
		['a patient with a linked Patient', [PATIENT_APPOINTMENT_SCOPE], { patientId }, { kind: 'patient', patientId }],
		[
			'a clinician with a Station',
			[CLINICIAN_APPOINTMENT_SCOPE],
			{ stations: new Set(['icu-1']) },
			{ kind: 'clinician', stations: new Set(['icu-1']), subject: 'sub-1' },
		],
	])('is %s', (_name, scopes, extra, expected) => {
		expect(actorOf(token(scopes, extra))).toEqual(expected);
	});

	it.each([
		['a patient scope without a linked Patient', [PATIENT_APPOINTMENT_SCOPE], {}],
		['a clinician scope without a Station', [CLINICIAN_APPOINTMENT_SCOPE], {}],
		[
			'both scopes',
			[PATIENT_APPOINTMENT_SCOPE, CLINICIAN_APPOINTMENT_SCOPE],
			{ patientId, stations: new Set(['icu-1']) },
		],
		['neither scope', ['openid'], { patientId, stations: new Set(['icu-1']) }],
	])('is nobody for %s', (_name, scopes, extra) => {
		expect(actorOf(token(scopes, extra))).toBeUndefined();
	});
});
