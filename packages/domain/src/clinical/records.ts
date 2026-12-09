// Clinical: the three records of a Patient's chart. Each carries a `version` that moves up by one on every update, which
// is what `If-Match` compares (see `access.ts`). Entities are read as values: nothing here changes a record in place.
import type { EncounterClassCode, EncounterStatus, ObservationStatus } from './value-sets.js';

export interface Patient {
	readonly id: string;
	readonly name: string;
	/** A calendar date, `YYYY-MM-DD`. */
	readonly birthDate: string;
	readonly version: number;
	readonly createdAt: Date;
	readonly updatedAt: Date;
}

export interface Encounter {
	readonly id: string;
	readonly patientId: string;
	readonly status: EncounterStatus;
	readonly classCode: EncounterClassCode;
	readonly startedAt: Date | null;
	readonly endedAt: Date | null;
	readonly reason: string | null;
	/** The Appointment this Encounter fulfils; at most one Encounter per Appointment. */
	readonly appointmentId: string | null;
	readonly version: number;
	readonly createdAt: Date;
	readonly updatedAt: Date;
}

/**
 * A measurement about a Patient. A quantity is stored as the text of its number with a `unit`, so the number comes back
 * exactly as the client sent it, whatever its magnitude; free text has no unit.
 */
export interface Observation {
	readonly id: string;
	readonly patientId: string;
	readonly encounterId: string | null;
	readonly code: string;
	readonly value: string;
	readonly unit: string | null;
	readonly status: ObservationStatus;
	readonly effectiveAt: Date;
	readonly version: number;
	readonly createdAt: Date;
	readonly updatedAt: Date;
}

/** The fields of a record a client chooses; the store assigns the id, version and timestamps. */
export type NewPatient = Pick<Patient, 'name' | 'birthDate'>;
export type NewEncounter = Pick<
	Encounter,
	'patientId' | 'status' | 'classCode' | 'startedAt' | 'endedAt' | 'reason' | 'appointmentId'
>;
export type NewObservation = Pick<
	Observation,
	'patientId' | 'encounterId' | 'code' | 'value' | 'unit' | 'status' | 'effectiveAt'
>;

/** A period that ends before it starts is no period. A missing end or start is open. */
export function periodEndsBeforeStart(
	start: string | Date | null | undefined,
	end: string | Date | null | undefined,
): boolean {
	if (start == null || end == null) return false;
	return new Date(end).getTime() < new Date(start).getTime();
}

/**
 * The number of a quantity Observation: a stored unit marks a quantity, and the text must be a finite number. Free text
 * (no unit), or a text that is no finite number, is no reading.
 */
export function readingOf(observation: Pick<Observation, 'value' | 'unit'>): number | undefined {
	if (observation.unit === null) return undefined;
	const reading = Number(observation.value);
	return Number.isFinite(reading) ? reading : undefined;
}
