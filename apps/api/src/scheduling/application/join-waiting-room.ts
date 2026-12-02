import { assertTransition, positionOf } from '@teleward/domain';
import { AppointmentNotFoundError } from './errors.js';
import type { AppointmentRecord, SchedulingStore } from './ports.js';

export interface Joined {
	appointment: AppointmentRecord;
	/** 1 is the head of the queue. */
	position: number;
	/** The WaitingRoom log position the queue was read at. */
	seq: number;
}

/**
 * A patient arrives and joins the WaitingRoom of their Appointment's Station: the Appointment moves booked to
 * arrived and its arrival time starts the wait. Joining again while waiting changes nothing and answers the current
 * position. Anything but a booked or an arrived Appointment is refused by the domain (`IllegalTransitionError`).
 * Someone else's Appointment looks like one that does not exist.
 */
export function joinWaitingRoom(
	store: SchedulingStore,
	input: { patientId: string; appointmentId: string; now: Date },
): Promise<Joined> {
	return store.transaction(async (tx) => {
		const found = await tx.lockAppointment(input.appointmentId);
		if (!found || found.patientId !== input.patientId) throw new AppointmentNotFoundError();
		let appointment = found;
		if (found.status !== 'arrived') {
			assertTransition(found.status, 'arrived');
			appointment = await tx.patchAppointment(found.id, { status: 'arrived', arrivedAt: input.now });
		}
		const { seq, queue } = await tx.publishQueue(appointment.stationId);
		// `publishQueue` refuses (QueueFullError) a queue over its bound, under the Station's sequence lock.
		const position = positionOf(queue, appointment.id);
		if (position === undefined) throw new Error('an arrived Appointment is missing from its own queue');
		return { appointment, position, seq };
	});
}
