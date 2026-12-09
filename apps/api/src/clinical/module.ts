import type { Encounter, NewEncounter, NewObservation, NewPatient, Observation, Patient } from '@teleward/domain';
import type { Database } from '../infrastructure/persistence/database.js';
import type { EncounterFilter, ObservationFilter, PatientFilter } from './application/ports.js';
import { recordsOver, type Records } from './application/records.js';
import { createClinicalRepositories } from './infrastructure/clinical-store.js';

export interface ClinicalOptions {
	/**
	 * Stores a new Observation. Clinical owns the record, but a new reading is also a Ward event and may raise an Alert
	 * in the same transaction, which is Monitoring's use case.
	 */
	recordObservation: (values: NewObservation) => Promise<Observation>;
}

/** What the interface layers (FHIR, GraphQL, the triage tools) need of Clinical: its three kinds of record. */
export interface ClinicalModule {
	patients: Records<Patient, NewPatient, PatientFilter>;
	encounters: Records<Encounter, NewEncounter, EncounterFilter>;
	observations: Records<Observation, NewObservation, ObservationFilter>;
}

export function createClinicalModule(db: Database, options: ClinicalOptions): ClinicalModule {
	const repositories = createClinicalRepositories(db);
	return {
		patients: recordsOver(repositories.patients),
		encounters: recordsOver(repositories.encounters),
		observations: recordsOver(repositories.observations, options.recordObservation),
	};
}
