import * as z from 'zod/mini';
import { APPOINTMENT_STATUSES, SLOT_MINUTES, TRIAGE_URGENCIES } from '@teleward/domain';
import { StationId } from '@teleward/monitoring-protocol';
import { Reason } from '@teleward/scheduling-protocol';

// Request schemas for the FHIR R4 Appointment subset this api stores. Like the clinical resources they are strict:
// an element the api does not store is a 400, never silently dropped.

/** The code system of the logical Location reference that names an Appointment's Station. */
export const STATION_SYSTEM = 'urn:teleward:station';

const uuidText = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const patientActor = z.strictObject({ reference: z.string().check(z.regex(new RegExp(`^Patient/${uuidText}$`, 'u'))) });
const stationActor = z.strictObject({
	type: z.literal('Location'),
	identifier: z.strictObject({ system: z.literal(STATION_SYSTEM), value: StationId }),
});
const participant = <A extends z.ZodMiniType>(actor: A) => z.strictObject({ actor, status: z.literal('accepted') });

const Instant = z.iso.datetime({ error: 'invalid' });

export const AppointmentBody = z
	.strictObject({
		resourceType: z.literal('Appointment'),
		id: z.optional(z.uuid()),
		meta: z.optional(z.looseObject({})),
		status: z.enum(APPOINTMENT_STATUSES),
		/** The triage urgency, 1 (most urgent) to 5. Absent means the default. */
		priority: z.optional(z.int().check(z.gte(TRIAGE_URGENCIES[0]), z.lte(TRIAGE_URGENCIES.at(-1)!))),
		start: Instant,
		end: z.optional(Instant),
		minutesDuration: z.optional(z.literal(SLOT_MINUTES)),
		reasonCode: z.array(z.strictObject({ text: Reason })).check(z.length(1)),
		// Exactly one Patient and one Station, in either order.
		participant: z.array(z.union([participant(patientActor), participant(stationActor)])).check(z.length(2)),
	})
	.check(
		z.refine(
			(body) =>
				body.participant.filter((entry) => 'reference' in entry.actor).length === 1 &&
				body.participant.filter((entry) => 'identifier' in entry.actor).length === 1,
			{ path: ['participant'], error: 'one Patient and one Station' },
		),
	);
export type AppointmentBody = z.output<typeof AppointmentBody>;

/** The Patient id and the Station of a validated body. */
export function participantsOf(body: AppointmentBody): { patientId: string; stationId: string } {
	let patientId = '';
	let stationId = '';
	for (const { actor } of body.participant) {
		if ('reference' in actor) patientId = actor.reference.slice('Patient/'.length).toLowerCase();
		else stationId = actor.identifier.value;
	}
	return { patientId, stationId };
}

const paging = {
	// Digits without a leading zero. Beyond the maximum the server answers with a page of the maximum (FHIR allows it).
	_count: z.optional(z.string().check(z.regex(/^[1-9][0-9]{0,8}$/u))),
	_cursor: z.optional(z.string().check(z.minLength(1), z.maxLength(200))),
};

const patientReference = z.string().check(z.regex(new RegExp(`^(Patient/)?${uuidText}$`, 'u')));

/**
 * One `date` parameter: an optional prefix and a date or a dateTime with a zone, for example `ge2026-12-03` or
 * `lt2026-12-03T09:30:00Z`. Anchored, with disjoint classes: linear on any input. The calendar and the clock are
 * checked after the shape (see `parseDateParam`).
 */
const DATE_PARAM =
	/^(eq|gt|lt|ge|le)?(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?)(Z|[+-]\d{2}:\d{2}))?$/u;
const DateParam = z.string().check(z.maxLength(40), z.regex(DATE_PARAM));

/** A status search: one status or a comma-separated list (FHIR "or"), each from the value set. */
const StatusParam = z.string().check(
	z.maxLength(80),
	z.refine((value) => value.split(',').every((status) => (APPOINTMENT_STATUSES as readonly string[]).includes(status))),
);

export const AppointmentSearch = z.object({
	...paging,
	patient: z.optional(patientReference),
	date: z.optional(z.union([DateParam, z.array(DateParam).check(z.maxLength(2))])),
	status: z.optional(StatusParam),
});

export interface DateBounds {
	/** Inclusive lower bound on the Slot start. */
	from?: Date;
	/** Exclusive upper bound. */
	before?: Date;
}

const WIDTH_MS = { day: 86_400_000, minute: 60_000, second: 1000, millisecond: 1 } as const;

/**
 * One `date` parameter as bounds on the start. A date with no time is the whole UTC day; a time without seconds is
 * that minute; with seconds that second; with a fraction that millisecond (FHIR: the value is the range its
 * precision covers). `eq` is the range, `ge` starts at its beginning, `gt` after its end, `lt` before its beginning,
 * `le` before its end. `undefined` for a date that is not on the calendar.
 */
export function parseDateParam(value: string): DateBounds | undefined {
	const match = DATE_PARAM.exec(value);
	if (!match) return undefined;
	const [, prefix = 'eq', date, time, zone] = match;
	if (!z.safeParse(z.iso.date(), date).success) return undefined;
	const text = time ? `${date}T${time.length === 5 ? `${time}:00` : time}${zone}` : `${date}T00:00:00Z`;
	if (time && !z.safeParse(z.iso.datetime({ offset: true }), text).success) return undefined;
	const lo = new Date(text);
	if (Number.isNaN(lo.getTime())) return undefined;
	const precision = !time ? 'day' : time.length === 5 ? 'minute' : time.length === 8 ? 'second' : 'millisecond';
	const hi = new Date(lo.getTime() + WIDTH_MS[precision]);
	switch (prefix) {
		case 'gt':
			return { from: hi };
		case 'ge':
			return { from: lo };
		case 'lt':
			return { before: lo };
		case 'le':
			return { before: hi };
		default:
			return { from: lo, before: hi };
	}
}

/** The bounds of one or two `date` parameters, ANDed. `undefined` when any is not a valid date. */
export function boundsOf(date: string | string[] | undefined): DateBounds | undefined {
	const values = date === undefined ? [] : [date].flat();
	const bounds: DateBounds = {};
	for (const value of values) {
		const one = parseDateParam(value);
		if (!one) return undefined;
		if (one.from && (!bounds.from || one.from > bounds.from)) bounds.from = one.from;
		if (one.before && (!bounds.before || one.before < bounds.before)) bounds.before = one.before;
	}
	return bounds;
}
