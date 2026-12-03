// The consultation a called patient and the Station's clinicians share (ticket 21). An in-progress Encounter is the
// consultation; the media-gateway asks the api who may upload or watch its webcam Stream, and a clinician's grid
// lists the in-progress consultations of a Station.
import { StationId } from '@teleward/monitoring-protocol';
import * as z from 'zod/mini';
import { MAX_QUEUE } from './waiting-room.js';

const Id = z.uuid();
const Instant = z.iso.datetime();

/** The api route the media-gateway calls with a caller's own bearer token. 200 allows, anything else refuses. */
export const consultationAccessPath = (encounterId: string): string => `/consultations/${encounterId}/media-access`;
/** The in-progress consultations of one Station, for its clinicians. */
export const stationConsultationsPath = (stationId: string): string => `/stations/${stationId}/consultations`;

/**
 * What a caller may do with an in-progress consultation's webcam Stream. The role comes from the verified token and
 * the database, never from the request: the patient of the Encounter uploads, a clinician of its Station watches.
 */
export const ConsultationAccess = z.object({
	encounterId: Id,
	role: z.enum(['patient', 'clinician']),
});
export type ConsultationAccess = z.infer<typeof ConsultationAccess>;

export const StationConsultation = z.object({
	encounterId: Id,
	appointmentId: Id,
	startedAt: Instant,
});
export type StationConsultation = z.infer<typeof StationConsultation>;

export const StationConsultations = z.object({
	stationId: StationId,
	consultations: z.array(StationConsultation).check(z.maxLength(MAX_QUEUE)),
});
export type StationConsultations = z.infer<typeof StationConsultations>;
