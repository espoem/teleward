import type { Response } from 'express';
import { accessTokenOf, compartmentOf } from './compartment.js';

const patientId = '019d0000-0000-7000-8000-000000000001';
const token = (scopes: string[], id?: string) => ({
	scopes: new Set(scopes),
	stations: new Set<string>(),
	...(id ? { patientId: id } : {}),
});

describe('compartmentOf', () => {
	it('gives user/*.read every record', () => {
		expect(compartmentOf(token(['user/*.read']))).toEqual({ kind: 'all' });
	});

	it('limits patient/*.read to the linked Patient', () => {
		expect(compartmentOf(token(['patient/*.read'], patientId))).toEqual({ kind: 'patient', patientId });
	});

	it('gives patient/*.read with no linked Patient nothing', () => {
		expect(compartmentOf(token(['patient/*.read']))).toBeUndefined();
	});

	it('does not let a linked Patient widen a token without the patient scope', () => {
		expect(compartmentOf(token(['launch', 'fhirUser'], patientId))).toBeUndefined();
		expect(compartmentOf(token(['user/*.write'], patientId))).toBeUndefined();
	});

	it('lets the clinician scope win over a patient link', () => {
		expect(compartmentOf(token(['user/*.read', 'patient/*.read'], patientId))).toEqual({ kind: 'all' });
	});
});

describe('accessTokenOf', () => {
	it('throws for a route that is not behind requireScope, so it fails closed with a 500', () => {
		expect(() => accessTokenOf({ locals: {} } as unknown as Response)).toThrow('requireScope');
		expect(() => accessTokenOf({ locals: { accessToken: 'x' } } as unknown as Response)).toThrow('requireScope');
	});
});
