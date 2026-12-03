import type { TriageUrgency } from '@teleward/domain';
import { mayWorkStation, type Actor } from './actor.js';
import { AppointmentNotFoundError, NotPermittedError } from './errors.js';
import type { AppointmentRecord, SchedulingStore } from './ports.js';

export interface AssignUrgencyInput {
	actor: Actor;
	appointmentId: string;
	urgency: TriageUrgency;
}

/** An Appointment that is still to be seen: booked, or waiting in the WaitingRoom. */
const OPEN_STATUSES: readonly AppointmentRecord['status'][] = ['booked', 'arrived'];

/**
 * A clinician sets the triage urgency of an Appointment of their Station (the AI triage assistant's write, ADR 0014).
 * The row is locked, only the urgency changes, and when the Appointment waits in the WaitingRoom the queue is
 * republished in the same transaction, so every open WaitingRoom stream shows the new order at once. An Appointment
 * of another Station looks like one that does not exist.
 */
export function assignUrgency(store: SchedulingStore, input: AssignUrgencyInput): Promise<AppointmentRecord> {
	return store.transaction(async (tx) => {
		const found = await tx.lockAppointment(input.appointmentId);
		if (!found || !mayWorkStation(input.actor, found.stationId)) throw new AppointmentNotFoundError();
		if (!OPEN_STATUSES.includes(found.status)) throw new NotPermittedError('triageUrgency');
		if (found.triageUrgency === input.urgency) return found;
		const updated = await tx.patchAppointment(found.id, { status: found.status, triageUrgency: input.urgency });
		if (updated.status === 'arrived') await tx.publishQueue(updated.stationId);
		return updated;
	});
}
