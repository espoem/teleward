import type {
	Compartment,
	Encounter,
	EncounterStatus,
	NewEncounter,
	NewObservation,
	NewPatient,
	Observation,
	Patient,
	VersionMatch,
} from '@teleward/domain';
import type { Page, PageRequest } from '../../shared/paging.js';

// The application layer states what it needs from storage; the infrastructure layer implements it with Drizzle. The
// types here carry no framework: records are domain entities, filters are plain values.

export interface PatientFilter {
	/** A case-insensitive part of the name. */
	nameContains?: string | undefined;
}
export interface EncounterFilter {
	patientId?: string | undefined;
	status?: EncounterStatus | undefined;
}
export interface ObservationFilter {
	patientId?: string | undefined;
	code?: string | undefined;
}

/** The one place that reads and writes a kind of clinical record. Patient, Encounter and Observation share its shape. */
export interface ClinicalRepository<Rec extends { id: string }, New, Filter> {
	get(id: string, compartment: Compartment): Promise<Rec | undefined>;
	exists(id: string, compartment: Compartment): Promise<boolean>;
	/** Newest first (id descending). `filter` narrows the search, the compartment always applies. */
	page(filter: Filter, compartment: Compartment, request: PageRequest): Promise<Page<Rec>>;
	count(filter: Filter, compartment: Compartment): Promise<number>;
	insert(values: New): Promise<Rec>;
	/**
	 * Compare-and-swap: the update itself carries the version predicate, so two writers holding the same version cannot
	 * both win. Resolves `undefined` when no record matched the id, compartment, and versions.
	 */
	update(id: string, values: New, match: VersionMatch, compartment: Compartment): Promise<Rec | undefined>;
}

export interface ClinicalRepositories {
	patients: ClinicalRepository<Patient, NewPatient, PatientFilter>;
	encounters: ClinicalRepository<Encounter, NewEncounter, EncounterFilter>;
	observations: ClinicalRepository<Observation, NewObservation, ObservationFilter>;
}

/** An Appointment seen from Clinical: only whose it is. */
export type FindAppointmentPatient = (appointmentId: string) => Promise<string | undefined>;
