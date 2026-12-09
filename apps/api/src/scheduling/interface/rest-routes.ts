import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import * as z from 'zod/mini';
import type { AccessTokenVerifier } from '@teleward/identity';
import { StationId } from '@teleward/monitoring-protocol';
import {
	APPOINTMENTS_PATH,
	BookedAppointment,
	bookAppointmentRequest,
	fieldErrors,
	type PatientEvent,
} from '@teleward/scheduling-protocol';
import { slotEnd } from '@teleward/domain';
import { accessTokenOf } from '../../interface/http/access-token.js';
import { sendProblem } from '../../interface/http/problem.js';
import { requireScope } from '../../interface/http/require-scope.js';
import type { LoggedEvent, StreamHub } from '../../interface/sse/stream-hub.js';
import type { Actor } from '../application/actor.js';
import { bookAppointment } from '../application/book-appointment.js';
import { callNextPatient } from '../application/call-next-patient.js';
import { consultationAccess, stationConsultations } from '../application/consultations.js';
import { joinWaitingRoom } from '../application/join-waiting-room.js';
import { mayWorkStation } from '../application/actor.js';
import type { AppointmentRecord } from '../application/ports.js';
import { patientWaitingSnapshot, stationQueueSnapshot } from '../application/waiting-room-snapshots.js';
import type { SchedulingModule } from '../module.js';
import {
	actorOf,
	APPOINTMENT_SCOPES,
	CLINICIAN_APPOINTMENT_SCOPE,
	PATIENT_APPOINTMENT_SCOPE,
} from './actor-of-token.js';
import { sendSchedulingError } from './errors.js';

const AppointmentId = z.uuid();

/** An async handler whose failures are answered here when a use case reported them, and by the error handler otherwise. */
const handle =
	(run: (req: Request, res: Response) => Promise<void>): RequestHandler =>
	async (req: Request, res: Response, next: NextFunction) => {
		try {
			await run(req, res);
		} catch (error) {
			if (!sendSchedulingError(res, error, false)) next(error);
		}
	};

export function toBooked(record: AppointmentRecord): BookedAppointment {
	return {
		id: record.id,
		stationId: record.stationId,
		start: record.start.toISOString(),
		end: slotEnd(record.start).toISOString(),
		status: record.status === 'proposed' ? 'proposed' : 'booked',
		reason: record.reason,
	};
}

/** The patient's view of one logged event: their own position and call, nothing about anyone else. */
export function presentToPatient(
	appointmentId: string,
	event: LoggedEvent,
): { event: string; data: PatientEvent['data'] } | undefined {
	const payload = event.payload as Record<string, unknown>;
	if (event.eventType === 'queue') {
		const queue = payload['queue'];
		if (!Array.isArray(queue)) return undefined;
		const index = queue.findIndex((entry: { appointmentId?: unknown }) => entry.appointmentId === appointmentId);
		return index === -1 ? undefined : { event: 'position', data: { appointmentId, position: index + 1 } };
	}
	if (event.eventType === 'called' && payload['appointmentId'] === appointmentId) {
		return { event: 'called', data: { appointmentId, encounterId: String(payload['encounterId']) } };
	}
	if (event.eventType === 'left' && payload['appointmentId'] === appointmentId) {
		return { event: 'left', data: { appointmentId } };
	}
	return undefined;
}

/** The actor of the verified token, or a 403 (no linked Patient, no Station). */
function actorOrForbid(res: Response): Actor | undefined {
	const actor = actorOf(accessTokenOf(res));
	if (!actor) sendProblem(res, 403, 'The access token is not linked to a Patient or a Station.');
	return actor;
}

function appointmentIdOf(req: Request, res: Response): string | undefined {
	const id = AppointmentId.safeParse(req.params['id']);
	if (!id.success) return void sendProblem(res, 404, 'Appointment not found.');
	return id.data.toLowerCase();
}

function encounterIdOf(req: Request, res: Response): string | undefined {
	const id = AppointmentId.safeParse(req.params['encounterId']);
	if (!id.success) return void sendProblem(res, 404, 'Consultation not found.');
	return id.data.toLowerCase();
}

function patientActor(res: Response) {
	const actor = actorOrForbid(res);
	return actor?.kind === 'patient' ? actor : undefined;
}
function stationActor(req: Request, res: Response): { actor: Actor; stationId: string } | undefined {
	const station = StationId.safeParse(req.params['stationId']);
	if (!station.success) return void sendProblem(res, 404);
	const actor = actorOrForbid(res);
	if (!actor) return undefined;
	if (!mayWorkStation(actor, station.data)) {
		return void sendProblem(res, 403, 'The access token grants no access to this Station.');
	}
	return { actor, stationId: station.data };
}

/**
 * The non-FHIR REST surface of Scheduling (RFC 9457 errors): the booking form, the patient's WaitingRoom, the
 * clinician's WaitingRoom and "call next", and the two SSE streams. Every route runs the rate limiter first, then
 * the access token and an Appointment scope; the Patient and the Stations are read from the token.
 */
export function registerSchedulingRoutes(
	app: Express,
	scheduling: SchedulingModule,
	accessTokens: AccessTokenVerifier,
	preAuth: readonly RequestHandler[],
	hub: StreamHub,
): void {
	const patientOnly = [...preAuth, requireScope(accessTokens, PATIENT_APPOINTMENT_SCOPE)];
	const clinicianOnly = [...preAuth, requireScope(accessTokens, CLINICIAN_APPOINTMENT_SCOPE)];
	// The media-gateway asks this with the caller's own bearer token, for a patient and a clinician alike.
	const eitherRole = [...preAuth, requireScope(accessTokens, APPOINTMENT_SCOPES)];
	const { store, reads } = scheduling;

	// A patient books a Slot for themself. The body names no patient; a body that does is refused as unknown.
	app.post(
		APPOINTMENTS_PATH,
		...patientOnly,
		handle(async (req, res) => {
			const actor = patientActor(res);
			if (!actor) return;
			const body = z.safeParse(bookAppointmentRequest(scheduling.now), req.body);
			if (!body.success) {
				return sendProblem(res, 400, 'The booking request is invalid.', fieldErrors(body.error));
			}
			if (!scheduling.stationIds.has(body.data.stationId)) {
				return sendProblem(res, 400, 'The booking request is invalid.', [{ field: 'stationId', code: 'invalid' }]);
			}
			const booked = await bookAppointment(store, {
				patientId: actor.patientId,
				stationId: body.data.stationId,
				start: new Date(body.data.start),
				reason: body.data.reason,
			});
			res.status(201).set('Location', `/fhir/Appointment/${booked.id}`).json(toBooked(booked));
		}),
	);

	// The patient arrives and joins the WaitingRoom of their Appointment; joining twice answers the same position.
	app.post(
		'/appointments/:id/waiting-room',
		...patientOnly,
		handle(async (req, res) => {
			const actor = patientActor(res);
			const id = appointmentIdOf(req, res);
			if (!actor || !id) return;
			const joined = await joinWaitingRoom(store, {
				patientId: actor.patientId,
				appointmentId: id,
				now: scheduling.now(),
			});
			res.json({ seq: joined.seq, appointmentId: id, status: 'waiting', position: joined.position });
		}),
	);

	app.get(
		'/appointments/:id/waiting-room',
		...patientOnly,
		handle(async (req, res) => {
			const actor = patientActor(res);
			const id = appointmentIdOf(req, res);
			if (!actor || !id) return;
			res.json(await patientWaitingSnapshot(reads, actor, id));
		}),
	);

	// The patient's stream: the Station's log, projected to this patient's own events.
	app.get(
		'/appointments/:id/waiting-room/events',
		...patientOnly,
		handle(async (req, res) => {
			const actor = patientActor(res);
			const id = appointmentIdOf(req, res);
			if (!actor || !id) return;
			// One lookup decides: the Appointment must be this patient's. Anything else is "not found".
			const appointment = await reads.findAppointment(id);
			if (!appointment || appointment.patientId !== actor.patientId)
				return void sendProblem(res, 404, 'Appointment not found.');
			await hub.serve(req, res, {
				log: scheduling.waitingRoomLog,
				scope: appointment.stationId,
				// Patients fill their own cap: they cannot keep the clinicians' feed out.
				group: 'waiting-room-patients',
				present: (event) => presentToPatient(id, event),
			});
		}),
	);

	app.get(
		'/stations/:stationId/waiting-room',
		...clinicianOnly,
		handle(async (req, res) => {
			const target = stationActor(req, res);
			if (!target) return;
			res.json(await stationQueueSnapshot(reads, target.actor, target.stationId));
		}),
	);

	app.get(
		'/stations/:stationId/waiting-room/events',
		...clinicianOnly,
		handle(async (req, res) => {
			const target = stationActor(req, res);
			if (!target) return;
			await hub.serve(req, res, {
				log: scheduling.waitingRoomLog,
				scope: target.stationId,
				group: 'waiting-room-clinicians',
			});
		}),
	);

	// Call next patient: the head of the queue becomes an Encounter. 204 when nobody waits.
	app.post(
		'/stations/:stationId/waiting-room/call-next',
		...clinicianOnly,
		handle(async (req, res) => {
			const target = stationActor(req, res);
			if (!target || target.actor.kind !== 'clinician') return;
			const called = await callNextPatient(store, {
				stationId: target.stationId,
				calledBy: target.actor.subject ?? 'unknown',
				now: scheduling.now(),
			});
			if (!called) return void res.status(204).end();
			res.json(called);
		}),
	);

	// May this caller use the webcam Stream of this Encounter, and as what? 404 for every refusal alike, so the answer
	// does not tell a patient whether another patient's consultation exists. The gateway treats any non-200 as a refusal.
	app.get(
		'/consultations/:encounterId/media-access',
		...eitherRole,
		handle(async (req, res) => {
			const actor = actorOrForbid(res);
			const encounterId = encounterIdOf(req, res);
			if (!actor || !encounterId) return;
			const access = await consultationAccess(reads, actor, encounterId);
			if (!access) return void sendProblem(res, 404, 'Consultation not found.');
			res.json(access);
		}),
	);

	// The Station's consultations in progress: the grid shows one patient webcam tile for each.
	app.get(
		'/stations/:stationId/consultations',
		...clinicianOnly,
		handle(async (req, res) => {
			const target = stationActor(req, res);
			if (!target) return;
			res.json(await stationConsultations(reads, target.actor, target.stationId));
		}),
	);
}
