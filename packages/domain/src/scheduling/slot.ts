// A Slot is a fixed 30-minute window that starts on the hour or the half hour (UTC). One Appointment holds a Slot
// of a Station at a time (the database enforces it). A Slot is identified by its start.

export const SLOT_MINUTES = 30;
const SLOT_MS = SLOT_MINUTES * 60_000;
/** How far ahead a patient may book. */
export const MAX_BOOKING_DAYS = 90;

/** True when the instant is a valid Slot start: a whole number of Slots after the epoch, so :00 or :30 UTC. */
export const isSlotStart = (start: Date): boolean =>
	Number.isFinite(start.getTime()) && start.getTime() % SLOT_MS === 0;

/**
 * The Slot starts in `[from, before)`, in order: exactly the instants `isSlotStart` accepts. A form lists these in
 * the patient's own time zone, so in a zone whose offset is not a whole half hour (Nepal, +05:45) the local
 * times read :15 and :45, and every one of them is a valid Slot.
 */
export function slotStartsBetween(from: Date, before: Date): Date[] {
	const starts: Date[] = [];
	if (!Number.isFinite(from.getTime()) || !Number.isFinite(before.getTime())) return starts;
	for (let at = Math.ceil(from.getTime() / SLOT_MS) * SLOT_MS; at < before.getTime(); at += SLOT_MS) {
		starts.push(new Date(at));
	}
	return starts;
}

export const slotEnd = (start: Date): Date => new Date(start.getTime() + SLOT_MS);

export type BookingWindowViolation = 'in-the-past' | 'too-far-ahead' | 'invalid-date';

/** Why a Slot cannot be booked at `now`, or `undefined` when it can: it must start after now and within 90 days. */
export function bookingWindowViolation(start: Date, now: Date): BookingWindowViolation | undefined {
	if (!Number.isFinite(start.getTime()) || !Number.isFinite(now.getTime())) return 'invalid-date';
	if (start.getTime() <= now.getTime()) return 'in-the-past';
	if (start.getTime() > now.getTime() + MAX_BOOKING_DAYS * 86_400_000) return 'too-far-ahead';
	return undefined;
}
