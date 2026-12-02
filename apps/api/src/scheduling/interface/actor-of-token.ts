import type { VerifiedAccessToken } from '@teleward/identity';
import type { Actor } from '../application/actor.js';

/** `patient/Appointment.*`: the patient books and manages their own Appointments. */
export const PATIENT_APPOINTMENT_SCOPE = 'patient/Appointment.*';
/** `user/Appointment.*`: a clinician works the Appointments of their Stations. */
export const CLINICIAN_APPOINTMENT_SCOPE = 'user/Appointment.*';
export const APPOINTMENT_SCOPES = [PATIENT_APPOINTMENT_SCOPE, CLINICIAN_APPOINTMENT_SCOPE] as const;

/**
 * Who a verified token acts as, or `undefined` (the caller answers 403). It fails closed:
 * - a token with both Appointment scopes has no single role, so it is nobody;
 * - a patient scope needs `patientId`, which `withLinkedPatient` sets from the api's own `sub` to Patient link (never from a claim);
 * - a clinician scope needs at least one `station-<slug>` group, because a clinician works only their Stations.
 * The Patient comes from that server-side link and the Stations from the token's groups, never from a request body or a query.
 */
export function actorOf(token: VerifiedAccessToken): Actor | undefined {
	const patient = token.scopes.has(PATIENT_APPOINTMENT_SCOPE);
	const clinician = token.scopes.has(CLINICIAN_APPOINTMENT_SCOPE);
	if (patient === clinician) return undefined;
	if (patient) return token.patientId ? { kind: 'patient', patientId: token.patientId } : undefined;
	return token.stations.size > 0 ? { kind: 'clinician', stations: token.stations, subject: token.subject } : undefined;
}
