export {
	APPOINTMENT_STATUSES,
	APPOINTMENT_TRANSITIONS,
	assertTransition,
	canTransition,
	holdsSlot,
	IllegalTransitionError,
	IN_WAITING_ROOM,
	type AppointmentStatus,
} from './appointment.js';
export {
	bookingWindowViolation,
	isSlotStart,
	MAX_BOOKING_DAYS,
	SLOT_MINUTES,
	slotEnd,
	type BookingWindowViolation,
} from './slot.js';
export { DEFAULT_TRIAGE_URGENCY, isTriageUrgency, TRIAGE_URGENCIES, type TriageUrgency } from './triage.js';
export { compareWaiting, orderWaitingRoom, positionOf, type WaitingEntry } from './waiting-room.js';
