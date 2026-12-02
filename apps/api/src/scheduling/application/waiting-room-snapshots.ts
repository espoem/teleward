import { positionOf } from '@teleward/domain';
import type { PatientWaitingSnapshot, StationQueueSnapshot } from '@teleward/scheduling-protocol';
import type { Actor } from './actor.js';
import { mayRead, mayWorkStation } from './actor.js';
import { AppointmentNotFoundError, NotPermittedError } from './errors.js';
import type { SchedulingReads } from './ports.js';

/** A Station's whole queue, for a clinician of that Station. */
export async function stationQueueSnapshot(
	reads: SchedulingReads,
	actor: Actor,
	stationId: string,
): Promise<StationQueueSnapshot> {
	if (!mayWorkStation(actor, stationId)) throw new NotPermittedError();
	const { seq, queue } = await reads.stationQueue(stationId);
	return { seq, stationId, queue };
}

/**
 * Where a patient stands, for the patient of that Appointment only. The log position is read before the queue, so a
 * client that follows the stream from `seq` may see one update twice and never misses one.
 */
export async function patientWaitingSnapshot(
	reads: SchedulingReads,
	actor: Actor,
	appointmentId: string,
): Promise<PatientWaitingSnapshot> {
	const appointment = await reads.findAppointment(appointmentId);
	if (!appointment || actor.kind !== 'patient' || !mayRead(actor, appointment)) throw new AppointmentNotFoundError();
	const { seq, queue } = await reads.stationQueue(appointment.stationId);
	switch (appointment.status) {
		case 'arrived': {
			const position = positionOf(queue, appointment.id);
			return position === undefined
				? { seq, appointmentId, status: 'waiting' }
				: { seq, appointmentId, status: 'waiting', position };
		}
		case 'fulfilled': {
			const encounterId = await reads.encounterOf(appointment.id);
			return encounterId === undefined
				? { seq, appointmentId, status: 'called' }
				: { seq, appointmentId, status: 'called', encounterId };
		}
		case 'cancelled':
		case 'noshow':
			return { seq, appointmentId, status: 'left' };
		case 'proposed':
		case 'booked':
			return { seq, appointmentId, status: 'not-arrived' };
	}
}
