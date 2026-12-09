import type { Encounter, NewEncounter, NewObservation, NewPatient, Observation, Patient } from '@teleward/domain';
import type { EncounterBody, ObservationBody, PatientBody } from './fhir-schemas.js';
import type * as z from 'zod/mini';

// Domain records to FHIR R4 resources (reads) and validated bodies to new-record values (writes). Each resource has
// one mapper pair; the GraphQL schema exposes the same records, so nothing else maps a Patient.

const meta = (row: { version: number; updatedAt: Date }): fhir4.Meta => ({
	versionId: String(row.version),
	lastUpdated: row.updatedAt.toISOString(),
});

export function patientToFhir(row: Patient): fhir4.Patient {
	return {
		resourceType: 'Patient',
		id: row.id,
		meta: meta(row),
		name: [{ text: row.name }],
		birthDate: row.birthDate,
	};
}

export const patientValues = (body: z.output<typeof PatientBody>): NewPatient => ({
	name: body.name[0]!.text,
	birthDate: body.birthDate,
});

export function encounterToFhir(row: Encounter): fhir4.Encounter {
	return {
		resourceType: 'Encounter',
		id: row.id,
		meta: meta(row),
		status: row.status as fhir4.Encounter['status'],
		class: { system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode', code: row.classCode },
		subject: { reference: `Patient/${row.patientId}` },
		...(row.appointmentId ? { appointment: [{ reference: `Appointment/${row.appointmentId}` }] } : {}),
		...(row.startedAt || row.endedAt
			? {
					period: {
						...(row.startedAt ? { start: row.startedAt.toISOString() } : {}),
						...(row.endedAt ? { end: row.endedAt.toISOString() } : {}),
					},
				}
			: {}),
		...(row.reason ? { reasonCode: [{ text: row.reason }] } : {}),
	};
}

/** The id of the Patient in `Patient/<uuid>`. The schema already proved the shape. */
const referencedId = (reference: string): string => reference.slice(reference.indexOf('/') + 1).toLowerCase();

export const encounterValues = (body: z.output<typeof EncounterBody>): NewEncounter => ({
	patientId: referencedId(body.subject.reference),
	appointmentId: body.appointment ? referencedId(body.appointment[0]!.reference) : null,
	status: body.status,
	classCode: body.class.code,
	startedAt: body.period?.start ? new Date(body.period.start) : null,
	endedAt: body.period?.end ? new Date(body.period.end) : null,
	reason: body.reasonCode?.[0]?.text ?? null,
});

export function observationToFhir(row: Observation): fhir4.Observation {
	return {
		resourceType: 'Observation',
		id: row.id,
		meta: meta(row),
		status: row.status as fhir4.Observation['status'],
		code: { text: row.code },
		subject: { reference: `Patient/${row.patientId}` },
		...(row.encounterId ? { encounter: { reference: `Encounter/${row.encounterId}` } } : {}),
		effectiveDateTime: row.effectiveAt.toISOString(),
		// A stored unit marks a quantity; the schema requires a unit on every valueQuantity.
		...(row.unit ? { valueQuantity: { value: Number(row.value), unit: row.unit } } : { valueString: row.value }),
	};
}

export const observationValues = (body: z.output<typeof ObservationBody>): NewObservation => ({
	patientId: referencedId(body.subject.reference),
	encounterId: body.encounter ? referencedId(body.encounter.reference) : null,
	status: body.status,
	code: body.code.text,
	effectiveAt: new Date(body.effectiveDateTime),
	value: body.valueQuantity ? String(body.valueQuantity.value) : body.valueString!,
	unit: body.valueQuantity?.unit ?? null,
});
