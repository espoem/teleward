// Scheduling: the Appointment life cycle. The six statuses are the FHIR R4 `AppointmentStatus` values this
// product uses. The table below is the only place that says which move is legal, and `assertTransition` is the
// only way the application changes a status, so an illegal move is refused wherever it is asked for (the booking
// form, a FHIR update, the WaitingRoom).

export const APPOINTMENT_STATUSES = ['proposed', 'booked', 'arrived', 'fulfilled', 'cancelled', 'noshow'] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

/**
 * From each status, the statuses it may move to.
 * - proposed: a request nobody confirmed. It is confirmed (booked) or withdrawn (cancelled).
 * - booked: the Slot is reserved. The patient arrives, the booking is cancelled, or nobody comes (noshow).
 * - arrived: in the WaitingRoom. The patient is called (fulfilled) or leaves (cancelled). A patient who arrived did
 *   not "not show up", so noshow is not legal from here.
 * - fulfilled, cancelled, noshow: final.
 */
export const APPOINTMENT_TRANSITIONS: Readonly<Record<AppointmentStatus, readonly AppointmentStatus[]>> = Object.freeze(
	{
		proposed: Object.freeze(['booked', 'cancelled'] as const),
		booked: Object.freeze(['arrived', 'cancelled', 'noshow'] as const),
		arrived: Object.freeze(['fulfilled', 'cancelled'] as const),
		fulfilled: Object.freeze([] as const),
		cancelled: Object.freeze([] as const),
		noshow: Object.freeze([] as const),
	},
);

export function canTransition(from: AppointmentStatus, to: AppointmentStatus): boolean {
	return APPOINTMENT_TRANSITIONS[from].includes(to);
}

/** Thrown for a move the table does not allow. The message names statuses only, never client data. */
export class IllegalTransitionError extends Error {
	override readonly name = 'IllegalTransitionError';
	constructor(
		readonly from: AppointmentStatus,
		readonly to: AppointmentStatus,
	) {
		super(`An Appointment cannot move from ${from} to ${to}.`);
	}
}

export function assertTransition(from: AppointmentStatus, to: AppointmentStatus): void {
	if (!canTransition(from, to)) throw new IllegalTransitionError(from, to);
}

/** A cancelled or missed Appointment gives its Slot back; every other status keeps it. */
export const holdsSlot = (status: AppointmentStatus): boolean => status !== 'cancelled' && status !== 'noshow';

/** The WaitingRoom of a Station is its Appointments in this status. */
export const IN_WAITING_ROOM: AppointmentStatus = 'arrived';
