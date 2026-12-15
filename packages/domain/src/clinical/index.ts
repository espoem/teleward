export { ALL_RECORDS, compartmentOf, type Compartment, type VersionMatch } from './access.js';
export { observationRecorded, type ObservationRecorded, type ObservationRecordedData } from './observation-recorded.js';
export {
	isValidEncounterPeriod,
	observationValueOf,
	periodEndsBeforeStart,
	readingOf,
	type Encounter,
	type NewEncounter,
	type NewObservation,
	type NewPatient,
	type Observation,
	type ObservationValue,
	type Patient,
} from './records.js';
export {
	ENCOUNTER_CLASS_CODES,
	ENCOUNTER_STATUSES,
	OBSERVATION_STATUSES,
	type EncounterClassCode,
	type EncounterStatus,
	type ObservationStatus,
} from './value-sets.js';
