import type { AppointmentRecord, SchedulingStore } from './ports.js';

export interface BookAppointmentInput {
	/** From the access token, never from the request body. */
	patientId: string;
	stationId: string;
	start: Date;
	reason: string;
	/** `booked` (the booking form) or `proposed` (a request a clinician has still to confirm). */
	status?: 'proposed' | 'booked';
}

/**
 * Books a Slot for a patient. The unique index on the Slot is the only referee: when two patients ask for the same
 * Slot at once, PostgreSQL lets one insert through and the other gets `SlotTakenError`. Booking and its outbox event
 * commit together.
 */
export function bookAppointment(store: SchedulingStore, input: BookAppointmentInput): Promise<AppointmentRecord> {
	return store.transaction(async (tx) => {
		const appointment = await tx.insertAppointment({
			patientId: input.patientId,
			stationId: input.stationId,
			start: input.start,
			reason: input.reason,
			status: input.status ?? 'booked',
		});
		await tx.raise({
			type: 'scheduling.appointment.booked',
			aggregateId: appointment.id,
			data: {
				appointmentId: appointment.id,
				patientId: appointment.patientId,
				stationId: appointment.stationId,
				start: appointment.start.toISOString(),
			},
		});
		return appointment;
	});
}
