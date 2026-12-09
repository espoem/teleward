import type { NewEncounter, NewObservation } from '@teleward/domain';
import type { FindAppointmentPatient } from './ports.js';

// Rules that tie a record to another one. They answer with the names of the failing elements (a FHIR element path
// such as `appointment`), which the interface puts in its error; an empty list means the links hold.

/** An Encounter that fulfils an Appointment belongs to that Appointment's Patient. */
export async function encounterLinkFailures(
	encounter: Pick<NewEncounter, 'patientId' | 'appointmentId'>,
	findAppointmentPatient: FindAppointmentPatient,
): Promise<string[]> {
	if (!encounter.appointmentId) return [];
	const appointmentPatient = await findAppointmentPatient(encounter.appointmentId);
	return appointmentPatient !== undefined && appointmentPatient !== encounter.patientId ? ['appointment'] : [];
}

/** An Observation of an Encounter belongs to that Encounter's Patient. */
export async function observationLinkFailures(
	observation: Pick<NewObservation, 'patientId' | 'encounterId'>,
	findEncounterPatient: (encounterId: string) => Promise<string | undefined>,
): Promise<string[]> {
	if (!observation.encounterId) return [];
	const encounterPatient = await findEncounterPatient(observation.encounterId);
	return encounterPatient !== undefined && encounterPatient !== observation.patientId ? ['encounter'] : [];
}
