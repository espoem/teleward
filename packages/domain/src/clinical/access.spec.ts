import { ALL_RECORDS, compartmentOf } from './access.js';

const patientId = '0198a0f0-0000-7000-8000-000000000003';
const token = (scopes: string[], linked?: string) => ({ scopes: new Set(scopes), patientId: linked });

describe('compartmentOf', () => {
	it('lets user/*.read see everything', () => {
		expect(compartmentOf(token(['user/*.read']))).toEqual({ kind: 'all' });
	});

	it('limits patient/*.read to the linked Patient', () => {
		expect(compartmentOf(token(['patient/*.read'], patientId))).toEqual({ kind: 'patient', patientId });
	});

	it('gives a patient token with no link nothing (fails closed)', () => {
		expect(compartmentOf(token(['patient/*.read']))).toBeUndefined();
	});

	it('gives scopes that grant no read nothing, even with a linked Patient', () => {
		expect(compartmentOf(token(['launch', 'fhirUser'], patientId))).toBeUndefined();
		expect(compartmentOf(token(['user/*.write'], patientId))).toBeUndefined();
		expect(compartmentOf(token([], patientId))).toBeUndefined();
	});

	it('lets the clinician scope win over a Patient link', () => {
		expect(compartmentOf(token(['user/*.read', 'patient/*.read'], patientId))).toEqual({ kind: 'all' });
	});

	it('returns a compartment nobody can widen', () => {
		const compartment = compartmentOf(token(['patient/*.read'], patientId))!;
		expect(Object.isFrozen(compartment)).toBe(true);
		expect(Object.isFrozen(ALL_RECORDS)).toBe(true);
	});
});
