export {
	APPOINTMENT_STATUSES,
	APPOINTMENT_TRANSITIONS,
	assertTransition,
	canTransition,
	holdsSlot,
	IllegalTransitionError,
	type AppointmentStatus,
} from './appointment.js';
export {
	bookingWindowViolation,
	isSlotStart,
	MAX_BOOKING_DAYS,
	SLOT_MINUTES,
	slotEnd,
	slotStartsBetween,
	type BookingWindowViolation,
} from './slot.js';
export { DEFAULT_TRIAGE_URGENCY, TRIAGE_URGENCIES, type TriageUrgency } from './triage.js';
export { compareWaiting, orderWaitingRoom, positionOf, type WaitingEntry } from './waiting-room.js';
