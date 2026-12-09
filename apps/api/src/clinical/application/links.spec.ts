import { describe, expect, it } from 'vitest';
import { encounterLinkFailures, observationLinkFailures } from './links.js';

describe('encounterLinkFailures', () => {
	it('has no failure for an Encounter with no Appointment', async () => {
		await expect(encounterLinkFailures({ patientId: 'p-1', appointmentId: null }, async () => 'p-2')).resolves.toEqual(
			[],
		);
	});

	it('fails the appointment element when the Appointment belongs to another Patient', async () => {
		await expect(encounterLinkFailures({ patientId: 'p-1', appointmentId: 'a-1' }, async () => 'p-2')).resolves.toEqual(
			['appointment'],
		);
	});

	it('accepts an Appointment of the same Patient, and one that is not found (the foreign key owns that)', async () => {
		await expect(encounterLinkFailures({ patientId: 'p-1', appointmentId: 'a-1' }, async () => 'p-1')).resolves.toEqual(
			[],
		);
		await expect(
			encounterLinkFailures({ patientId: 'p-1', appointmentId: 'a-1' }, async () => undefined),
		).resolves.toEqual([]);
	});
});

describe('observationLinkFailures', () => {
	it('has no failure for an Observation with no Encounter', async () => {
		await expect(observationLinkFailures({ patientId: 'p-1', encounterId: null }, async () => 'p-2')).resolves.toEqual(
			[],
		);
	});

	it('fails the encounter element when the Encounter belongs to another Patient', async () => {
		await expect(observationLinkFailures({ patientId: 'p-1', encounterId: 'e-1' }, async () => 'p-2')).resolves.toEqual(
			['encounter'],
		);
	});

	it('accepts an Encounter of the same Patient', async () => {
		await expect(observationLinkFailures({ patientId: 'p-1', encounterId: 'e-1' }, async () => 'p-1')).resolves.toEqual(
			[],
		);
	});
});
