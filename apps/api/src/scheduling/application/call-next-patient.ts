import { assertTransition } from '@teleward/domain';
import type { CalledPatient } from '@teleward/scheduling-protocol';
import type { SchedulingStore } from './ports.js';

/**
 * Calls the next patient of a Station: one action, one transaction. It claims the head of the WaitingRoom with
 * `FOR UPDATE SKIP LOCKED`, so two clinicians pressing the button together get two different patients, moves the
 * Appointment to `fulfilled` (FHIR has no in-progress Appointment status: the consultation is now an Encounter),
 * opens an in-progress Encounter linked to the Appointment and the Patient, and appends the events every WaitingRoom
 * client waits for. Resolves `undefined` when nobody is waiting.
 *
 * The caller has already checked that the clinician belongs to the Station.
 */
export function callNextPatient(
	store: SchedulingStore,
	input: { stationId: string; calledBy: string; now: Date },
): Promise<CalledPatient | undefined> {
	return store.transaction(async (tx) => {
		const head = await tx.claimHeadOfQueue(input.stationId);
		if (!head) return undefined;
		assertTransition(head.status, 'fulfilled');
		await tx.patchAppointment(head.id, { status: 'fulfilled', calledBy: input.calledBy, calledAt: input.now });
		const encounter = await tx.openEncounter({
			patientId: head.patientId,
			appointmentId: head.id,
			reason: head.reason,
			startedAt: input.now,
		});
		await tx.publishCalled({
			stationId: head.stationId,
			appointmentId: head.id,
			patientId: head.patientId,
			encounterId: encounter.id,
			calledAt: input.now.toISOString(),
		});
		await tx.publishQueue(head.stationId);
		await tx.raise({
			type: 'scheduling.patient.called',
			aggregateId: head.id,
			data: {
				appointmentId: head.id,
				patientId: head.patientId,
				stationId: head.stationId,
				encounterId: encounter.id,
				calledAt: input.now.toISOString(),
			},
		});
		return { appointmentId: head.id, patientId: head.patientId, encounterId: encounter.id };
	});
}
