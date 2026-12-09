import type { Encounter, Observation, Patient } from '@teleward/domain';
import type {
	clinicalEncounters,
	clinicalObservations,
	clinicalPatients,
} from '../../infrastructure/persistence/schema.js';

// Rows to domain records. The columns hold the FHIR value sets as text and carry a CHECK constraint on each, so the
// narrowing of `status` and `class_code` below restates what the database already guarantees.

type PatientRow = typeof clinicalPatients.$inferSelect;
type EncounterRow = typeof clinicalEncounters.$inferSelect;
type ObservationRow = typeof clinicalObservations.$inferSelect;

export const patientToDomain = (row: PatientRow): Patient => Object.freeze({ ...row });

export const encounterToDomain = (row: EncounterRow): Encounter =>
	Object.freeze({
		...row,
		status: row.status as Encounter['status'],
		classCode: row.classCode as Encounter['classCode'],
	});

export const observationToDomain = (row: ObservationRow): Observation =>
	Object.freeze({ ...row, status: row.status as Observation['status'] });
