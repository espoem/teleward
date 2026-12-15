declare const brand: unique symbol;

/** Branded string identifier preventing accidental cross-entity ID swaps at compile time. */
export type Brand<T extends string> = string & { readonly [brand]: T };

export type PatientId = Brand<'PatientId'>;
export type EncounterId = Brand<'EncounterId'>;
export type ObservationId = Brand<'ObservationId'>;
export type AppointmentId = Brand<'AppointmentId'>;
export type StationId = Brand<'StationId'>;
export type BedId = Brand<'BedId'>;
export type AlertId = Brand<'AlertId'>;

function nonEmpty<T extends string>(id: string, kind: T): Brand<T> {
	if (!id.trim()) throw new Error(`${kind} must be non-empty.`);
	return id as Brand<T>;
}

export const asPatientId = (id: string): PatientId => nonEmpty(id, 'PatientId');
export const asEncounterId = (id: string): EncounterId => nonEmpty(id, 'EncounterId');
export const asObservationId = (id: string): ObservationId => nonEmpty(id, 'ObservationId');
export const asAppointmentId = (id: string): AppointmentId => nonEmpty(id, 'AppointmentId');
export const asStationId = (id: string): StationId => nonEmpty(id, 'StationId');
export const asBedId = (id: string): BedId => nonEmpty(id, 'BedId');
export const asAlertId = (id: string): AlertId => nonEmpty(id, 'AlertId');
