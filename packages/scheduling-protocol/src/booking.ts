// The booking contract shared by the web form and the api. One zod/mini schema validates the form as the patient
// types and the request on the server, so the two cannot disagree. The patient is never in the body: the api takes
// the Patient from the access token, so a body that names one is refused (the object is strict).
import { bookingWindowViolation, isSlotStart, type BookingWindowViolation } from '@teleward/domain';
import { StationId } from '@teleward/monitoring-protocol';
import * as z from 'zod/mini';

/** The Slot starts of a time range, for a form that offers only what the schema below accepts. */
export { slotStartsBetween } from '@teleward/domain';

/** The reasons a field can be refused. Each is also the `message` of the schema check that raises it. */
export const FIELD_ERROR_CODES = [
	'required',
	'too-short',
	'too-long',
	'invalid',
	'not-a-slot',
	'in-the-past',
	'too-far-ahead',
	'slot-taken',
] as const;
export type FieldErrorCode = (typeof FIELD_ERROR_CODES)[number];

export const REASON_MIN = 3;
export const REASON_MAX = 500;

// The same pattern is the CHECK constraint of `scheduling_appointments.reason` (the parity test feeds one hostile
// table to both). It is written with \u escapes so PostgreSQL's regex engine reads the identical text, and it has
// no `u` flag so the source is portable. The first and last character must be neither a control character (C0, DEL,
// C1) nor whitespace (ASCII space, no-break space and the Unicode space separators); inside, anything but a control
// character. One star then one class, anchored: it backtracks at most once per position, so it is linear.
const CONTROL = '\\u0000-\\u001F\\u007F-\\u009F';
const SPACE = ' \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF';
export const REASON_PATTERN_SOURCE = `^[^${CONTROL}${SPACE}](?:[^${CONTROL}]*[^${CONTROL}${SPACE}])?$`;
const REASON_PATTERN = new RegExp(REASON_PATTERN_SOURCE);

const codePoints = (value: string): number => Array.from(value).length;

/** Why the patient is seeing a doctor: 3 to 500 characters, no control characters, no space at either end. */
export const Reason = z.string().check(
	z.refine((value) => value.length > 0, { error: 'required', abort: true }),
	z.refine((value) => codePoints(value) >= REASON_MIN, { error: 'too-short', abort: true }),
	z.refine((value) => codePoints(value) <= REASON_MAX, { error: 'too-long', abort: true }),
	z.regex(REASON_PATTERN, 'invalid'),
);

/** A Slot start as the api sends and accepts it: a UTC instant on the hour or the half hour. */
export const SlotStart = z.iso
	.datetime({ error: 'invalid' })
	.check(z.refine((value) => isSlotStart(new Date(value)), { error: 'not-a-slot' }));

export const BookAppointmentRequest = z.strictObject({
	stationId: StationId,
	start: SlotStart,
	reason: Reason,
});
export type BookAppointmentRequest = z.infer<typeof BookAppointmentRequest>;

/**
 * The request plus the rule that depends on the clock: a Slot must start in the future and within 90 days. The
 * clock is a parameter so the server and the tests control it; the form passes the browser's. The rule sits on the
 * field itself, so the form reports it while other fields are still wrong.
 */
export const bookAppointmentRequest = (now: () => Date) => {
	const violates = (start: string, expected: BookingWindowViolation) =>
		bookingWindowViolation(new Date(start), now()) === expected;
	return z.extend(BookAppointmentRequest, {
		start: SlotStart.check(
			z.refine((start) => !violates(start, 'in-the-past'), { error: 'in-the-past' }),
			z.refine((start) => !violates(start, 'too-far-ahead'), { error: 'too-far-ahead' }),
		),
	});
};

export interface FieldError {
	/** The dotted path of the field, for example `reason`. Never a value the client sent. */
	field: string;
	code: FieldErrorCode;
}

const isCode = (message: string): message is FieldErrorCode =>
	(FIELD_ERROR_CODES as readonly string[]).includes(message);

/** One entry per failed field (the first reason wins), from a failed parse. No client value is included. */
export function fieldErrors(error: { issues: readonly z.core.$ZodIssue[] }): FieldError[] {
	const found = new Map<string, FieldErrorCode>();
	for (const issue of error.issues) {
		const field = issue.path.map(String).join('.') || '(root)';
		if (!found.has(field)) found.set(field, isCode(issue.message) ? issue.message : 'invalid');
	}
	return [...found].map(([field, code]) => ({ field, code }));
}

/** The 201 body of a booking. */
export const BookedAppointment = z.object({
	id: z.uuid(),
	stationId: StationId,
	start: z.iso.datetime(),
	end: z.iso.datetime(),
	status: z.enum(['proposed', 'booked']),
	reason: Reason,
});
export type BookedAppointment = z.infer<typeof BookedAppointment>;

export const APPOINTMENTS_PATH = '/appointments';
