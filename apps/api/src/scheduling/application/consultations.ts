import type { ConsultationAccess, StationConsultations } from '@teleward/scheduling-protocol';
import type { Actor } from './actor.js';
import { mayWorkStation } from './actor.js';
import { NotPermittedError } from './errors.js';
import type { SchedulingReads } from './ports.js';

/** The FHIR `Encounter.status` of a consultation in progress; any other status has no webcam Stream. */
const IN_PROGRESS = 'in-progress';

/**
 * Whether `actor` may use the webcam Stream of an Encounter, and as what. Fails closed: an unknown Encounter, one
 * that is not in progress, one of another patient, and one of another Station all answer `undefined`, so the caller
 * cannot tell them apart. The patient of the Encounter uploads; a clinician of its Station watches.
 */
export async function consultationAccess(
	reads: SchedulingReads,
	actor: Actor,
	encounterId: string,
): Promise<ConsultationAccess | undefined> {
	const consultation = await reads.findConsultation(encounterId);
	if (consultation?.status !== IN_PROGRESS) return undefined;
	if (actor.kind === 'patient') {
		return actor.patientId === consultation.patientId ? { encounterId, role: 'patient' } : undefined;
	}
	return mayWorkStation(actor, consultation.stationId) ? { encounterId, role: 'clinician' } : undefined;
}

/** The in-progress consultations of a Station, for a clinician of that Station. */
export async function stationConsultations(
	reads: SchedulingReads,
	actor: Actor,
	stationId: string,
): Promise<StationConsultations> {
	if (!mayWorkStation(actor, stationId)) throw new NotPermittedError();
	const rows = await reads.stationConsultations(stationId);
	return {
		stationId,
		consultations: rows.map((row) => ({
			encounterId: row.encounterId,
			appointmentId: row.appointmentId,
			startedAt: row.startedAt.toISOString(),
		})),
	};
}
