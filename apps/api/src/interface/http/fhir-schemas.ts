import * as z from 'zod/mini';
import {
	ENCOUNTER_CLASS_CODES,
	ENCOUNTER_STATUSES,
	OBSERVATION_STATUSES,
} from '../../infrastructure/persistence/schema.js';

// Request schemas for the FHIR R4 subset this api stores. They are strict: an element the api does not store is
// a 400, never silently dropped, because a clinical record that loses a field it was given is worse than a
// rejected request. The `id` and `meta` a client reads back may be sent on a PUT (the id must match the URL).

/** C0 controls, DEL and C1 controls (U+0085 included). Tab, CR and LF are controls too: none of these fields hold them. */
const CONTROL = /\p{Cc}/u;

/** Free text: 1 to `max` characters, no control characters, no leading or trailing whitespace, never whitespace only. */
const text = (max: number) =>
	z.string().check(
		z.minLength(1),
		z.maxLength(max),
		z.refine((value) => !CONTROL.test(value) && value.trim() === value, 'control characters and edge whitespace'),
	);

/** A calendar date `YYYY-MM-DD`; year 0000 is not a FHIR date and PostgreSQL has no year 0. */
const fhirDate = z.iso.date().check(z.regex(/^(?!0000)/u));
/** A dateTime with a time and a zone, which is what `timestamptz` stores. */
const fhirDateTime = z.iso.datetime({ offset: true }).check(z.regex(/^(?!0000)/u));

const uuidText = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
/** A literal reference `Type/<uuid>`: relative, to a resource this server holds. */
const reference = (type: string) =>
	z.strictObject({ reference: z.string().check(z.regex(new RegExp(`^${type}/${uuidText}$`, 'u'))) });

const resourceId = z.optional(z.uuid());
const meta = z.optional(z.looseObject({}));
const one = <T extends z.ZodMiniType>(item: T) => z.array(item).check(z.length(1));

export const PatientBody = z.strictObject({
	resourceType: z.literal('Patient'),
	id: resourceId,
	meta,
	name: one(z.strictObject({ text: text(200) })),
	birthDate: fhirDate,
});

export const EncounterBody = z
	.strictObject({
		resourceType: z.literal('Encounter'),
		id: resourceId,
		meta,
		status: z.enum(ENCOUNTER_STATUSES),
		class: z.strictObject({
			system: z.optional(z.literal('http://terminology.hl7.org/CodeSystem/v3-ActCode')),
			code: z.enum(ENCOUNTER_CLASS_CODES),
		}),
		subject: reference('Patient'),
		// The Appointment this Encounter fulfils. "Call next" sets it; at most one Encounter per Appointment.
		appointment: z.optional(one(reference('Appointment'))),
		period: z.optional(z.strictObject({ start: z.optional(fhirDateTime), end: z.optional(fhirDateTime) })),
		reasonCode: z.optional(one(z.strictObject({ text: text(500) }))),
	})
	.check(
		z.refine(
			(body) => !body.period?.start || !body.period.end || Date.parse(body.period.start) <= Date.parse(body.period.end),
			{ path: ['period'], error: 'period ends before it starts' },
		),
	);

export const ObservationBody = z
	.strictObject({
		resourceType: z.literal('Observation'),
		id: resourceId,
		meta,
		status: z.enum(OBSERVATION_STATUSES),
		code: z.strictObject({ text: text(200) }),
		subject: reference('Patient'),
		encounter: z.optional(reference('Encounter')),
		effectiveDateTime: fhirDateTime,
		valueString: z.optional(text(500)),
		valueQuantity: z.optional(z.strictObject({ value: z.number(), unit: text(50) })),
	})
	.check(
		z.refine((body) => (body.valueString === undefined) !== (body.valueQuantity === undefined), {
			path: ['value[x]'],
			error: 'exactly one of valueString and valueQuantity',
		}),
	);

/** The first and only `id` of a resource URL. A malformed id is a resource that does not exist (404). */
export const ResourceId = z.uuid();

/** Search parameters every resource accepts. `_count` is a page size, `_cursor` the opaque continuation token. */
const paging = {
	// Digits without a leading zero. Beyond the maximum the server answers with a page of the maximum (FHIR allows it).
	_count: z.optional(z.string().check(z.regex(/^[1-9][0-9]{0,8}$/u))),
	_cursor: z.optional(z.string().check(z.minLength(1), z.maxLength(200))),
};
const patientReference = z.string().check(z.regex(new RegExp(`^(Patient/)?${uuidText}$`, 'u')));

export const PatientSearch = z.object({ ...paging, name: z.optional(text(200)) });
export const EncounterSearch = z.object({
	...paging,
	patient: z.optional(patientReference),
	status: z.optional(z.enum(ENCOUNTER_STATUSES)),
});
export const ObservationSearch = z.object({
	...paging,
	patient: z.optional(patientReference),
	code: z.optional(text(200)),
});

/** The dotted element paths of a failed parse, for an OperationOutcome `expression`. No client value is included. */
export function issuePaths(error: { issues: readonly z.core.$ZodIssue[] }): string[] {
	return [...new Set(error.issues.map((issue) => issue.path.map(String).join('.') || '(root)'))];
}
