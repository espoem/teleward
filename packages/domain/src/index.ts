export { createDomainEvent, type DomainEvent } from './shared/domain-event.js';
export {
	asAlertId,
	asAppointmentId,
	asBedId,
	asEncounterId,
	asObservationId,
	asPatientId,
	asStationId,
	type AlertId,
	type AppointmentId,
	type BedId,
	type Brand,
	type EncounterId,
	type ObservationId,
	type PatientId,
	type StationId,
} from './shared/brand.js';
export {
	cognitoScopeName,
	DEFAULT_RESOURCE_SERVER,
	DEMO_PATIENT_ID,
	normalizeScope,
	requestableScope,
	ROLE_SCOPES,
	ROLES,
	scopesOfClaim,
	SMART_SCOPES,
	type Role,
	type SmartScope,
} from './identity/scopes.js';
export * from './scheduling/index.js';
export * from './clinical/index.js';
export * from './directory/index.js';
export * from './monitoring/index.js';
