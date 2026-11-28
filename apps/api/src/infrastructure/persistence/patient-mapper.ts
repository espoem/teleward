import type { clinicalPatients } from './schema.js';

export interface PatientEntity {
	readonly id: string;
	readonly name: string;
	readonly birthDate: string;
	readonly createdAt: Date;
}

export type ClinicalPatientRow = typeof clinicalPatients.$inferSelect;
export type NewClinicalPatientRow = typeof clinicalPatients.$inferInsert;

export function patientToDomain(row: ClinicalPatientRow): PatientEntity {
	return Object.freeze({
		id: row.id,
		name: row.name,
		birthDate: row.birthDate,
		createdAt: row.createdAt,
	});
}

export function patientToPersistence(entity: PatientEntity): NewClinicalPatientRow {
	return {
		id: entity.id,
		name: entity.name,
		birthDate: entity.birthDate,
		createdAt: entity.createdAt,
	};
}

export const PatientMapper = {
	toDomain: patientToDomain,
	toPersistence: patientToPersistence,
};
