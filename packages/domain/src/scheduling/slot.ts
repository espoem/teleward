// A Slot is a fixed 30-minute window that starts on the hour or the half hour (UTC). One Appointment holds a Slot
// of a Station at a time (the database enforces it). A Slot is identified by its start.

export const SLOT_MINUTES = 30;
const SLOT_MS = SLOT_MINUTES * 60_000;
/** How far ahead a patient may book. */
export const MAX_BOOKING_DAYS = 90;

/** True when the instant is a valid Slot start: a whole number of Slots after the epoch, so :00 or :30 UTC. */
export const isSlotStart = (start: Date): boolean =>
	Number.isFinite(start.getTime()) && start.getTime() % SLOT_MS === 0;

export const slotEnd = (start: Date): Date => new Date(start.getTime() + SLOT_MS);

export type BookingWindowViolation = 'in-the-past' | 'too-far-ahead';

/** Why a Slot cannot be booked at `now`, or `undefined` when it can: it must start after now and within 90 days. */
export function bookingWindowViolation(start: Date, now: Date): BookingWindowViolation | undefined {
	if (start.getTime() <= now.getTime()) return 'in-the-past';
	if (start.getTime() > now.getTime() + MAX_BOOKING_DAYS * 86_400_000) return 'too-far-ahead';
	return undefined;
}
