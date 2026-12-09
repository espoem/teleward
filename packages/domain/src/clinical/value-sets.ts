// Clinical: the FHIR R4 value sets of the records this product stores. The api validates the same values at its
// boundary and its database keeps a CHECK on each, so a row that bypasses the api stays honest too.
export const ENCOUNTER_STATUSES = [
	'planned',
	'arrived',
	'triaged',
	'in-progress',
	'onleave',
	'finished',
	'cancelled',
	'entered-in-error',
	'unknown',
] as const;
export type EncounterStatus = (typeof ENCOUNTER_STATUSES)[number];

export const ENCOUNTER_CLASS_CODES = [
	'AMB',
	'EMER',
	'FLD',
	'HH',
	'IMP',
	'ACUTE',
	'NONAC',
	'OBSENC',
	'PRENC',
	'SS',
	'VR',
] as const;
export type EncounterClassCode = (typeof ENCOUNTER_CLASS_CODES)[number];

export const OBSERVATION_STATUSES = [
	'registered',
	'preliminary',
	'final',
	'amended',
	'corrected',
	'cancelled',
	'entered-in-error',
	'unknown',
] as const;
export type ObservationStatus = (typeof OBSERVATION_STATUSES)[number];
