import type { Express, RequestHandler, Response } from 'express';
import * as z from 'zod/mini';
import { DEFAULT_TRIAGE_URGENCY, SLOT_MINUTES, slotEnd, type AppointmentStatus } from '@teleward/domain';
import type { AccessTokenVerifier } from '@teleward/identity';
import { bookAppointmentRequest, fieldErrors } from '@teleward/scheduling-protocol';
import {
	decodeCursor,
	DEFAULT_PAGE_SIZE,
	encodeCursor,
	MAX_PAGE_SIZE,
} from '../../infrastructure/persistence/paging.js';
import { accessTokenOf } from '../../interface/http/compartment.js';
import { sendFhir, sendOutcome } from '../../interface/http/fhir-outcome.js';
import { baseUrl, nextUrl } from '../../interface/http/fhir-bundle.js';
import { issuePaths, ResourceId } from '../../interface/http/fhir-schemas.js';
import { etagOf, parseIfMatch } from '../../interface/http/if-match.js';
import { requireScope } from '../../interface/http/require-scope.js';
import { mayRead, type Actor } from '../application/actor.js';
import { bookAppointment } from '../application/book-appointment.js';
import { changeStatus } from '../application/change-status.js';
import type { AppointmentRecord, Compartment } from '../application/ports.js';
import type { SchedulingModule } from '../module.js';
import { actorOf, APPOINTMENT_SCOPES } from './actor-of-token.js';
import { sendSchedulingError } from './errors.js';
import {
	AppointmentBody,
	AppointmentSearch,
	boundsOf,
	participantsOf,
	STATION_SYSTEM,
} from './fhir-appointment-schemas.js';

/** The CapabilityStatement entry of the Appointment resource. */
export const APPOINTMENT_CAPABILITY = {
	type: 'Appointment',
	versioning: 'versioned',
	interaction: ['read', 'search-type', 'create', 'update'].map((code) => ({ code })),
	updateCreate: false,
	searchParam: [
		{ name: 'patient', type: 'reference' },
		{ name: 'date', type: 'date' },
		{ name: 'status', type: 'token' },
	],
} as const;

export function appointmentToFhir(row: AppointmentRecord): fhir4.Appointment {
	return {
		resourceType: 'Appointment',
		id: row.id,
		meta: { versionId: String(row.version), lastUpdated: row.updatedAt.toISOString() },
		status: row.status as fhir4.Appointment['status'],
		// The triage urgency is the FHIR priority; the default (3) stands until the AI triage assigns one.
		priority: row.triageUrgency,
		start: row.start.toISOString(),
		end: slotEnd(row.start).toISOString(),
		minutesDuration: SLOT_MINUTES,
		reasonCode: [{ text: row.reason }],
		participant: [
			{ actor: { reference: `Patient/${row.patientId}` }, status: 'accepted' },
			{
				actor: { type: 'Location', identifier: { system: STATION_SYSTEM, value: row.stationId } },
				status: 'accepted',
			},
		],
	};
}

/** The FHIR element each field of the booking schema belongs to, for `OperationOutcome.issue.expression`. */
const ELEMENT_OF_FIELD: Record<string, string> = { stationId: 'participant', start: 'start', reason: 'reasonCode' };

/** The status filter of a search, from `status=booked,arrived`. */
const statusesOf = (value: string | undefined): AppointmentStatus[] | undefined =>
	value === undefined ? undefined : [...new Set(value.split(',') as AppointmentStatus[])];

/** Two instants are the same moment however they are written (`:00Z` and `:00.000Z`). Both were validated as ISO instants. */
const sameInstant = (text: string, moment: Date): boolean => new Date(text).getTime() === moment.getTime();

/** An absent `end` is fine; a given one must be the end of the Slot that starts at `start`, as a moment. */
const isSlotEnd = (end: string | undefined, start: Date): boolean =>
	end === undefined || sameInstant(end, slotEnd(start));

const actorOrForbid = (res: Response): Actor | undefined => {
	const actor = actorOf(accessTokenOf(res));
	if (!actor) sendOutcome(res, 403, 'The access token is not linked to a Patient or a Station.');
	return actor;
};
const compartmentOf = (actor: Actor): Compartment =>
	actor.kind === 'patient'
		? { kind: 'patient', patientId: actor.patientId }
		: { kind: 'stations', stations: [...actor.stations] };

/**
 * FHIR R4 Appointment: create (a patient books), search (patient, date, status), read and update (status and
 * priority). Scopes: `patient/Appointment.*` reaches the patient's own Appointments, `user/Appointment.*` those of the
 * clinician's Stations. Every error is an OperationOutcome that names failing elements, never client values.
 * Mounted from `registerFhirRoutes`, before its catch-alls.
 */
export function registerAppointmentFhirRoutes(
	app: Express,
	scheduling: SchedulingModule,
	accessTokens: AccessTokenVerifier,
): void {
	const guard: RequestHandler = requireScope(accessTokens, APPOINTMENT_SCOPES, sendOutcome);
	const { store, reads } = scheduling;
	const path = '/fhir/Appointment';

	app.get(path, guard, async (req, res) => {
		const actor = actorOrForbid(res);
		if (!actor) return;
		const search = z.safeParse(AppointmentSearch, req.query);
		const bounds = search.success ? boundsOf(search.data.date) : undefined;
		const cursor =
			search.success && search.data['_cursor'] !== undefined ? decodeCursor(search.data['_cursor']) : undefined;
		if (!search.success || !bounds || (search.data['_cursor'] !== undefined && cursor === undefined)) {
			const expression = !search.success ? issuePaths(search.error) : !bounds ? ['date'] : ['_cursor'];
			return sendOutcome(res, 400, 'Invalid search parameters.', expression);
		}
		const { ['_count']: count, patient, status } = search.data;
		const size = count === undefined ? DEFAULT_PAGE_SIZE : Math.min(Number(count), MAX_PAGE_SIZE);
		const statuses = statusesOf(status);
		const found = await reads.searchAppointments({
			compartment: compartmentOf(actor),
			...(patient ? { patientId: patient.slice(patient.indexOf('/') + 1).toLowerCase() } : {}),
			...(statuses ? { statuses } : {}),
			...(bounds.from ? { startFrom: bounds.from } : {}),
			...(bounds.before ? { startBefore: bounds.before } : {}),
			size,
			...(cursor ? { after: cursor } : {}),
		});
		const base = baseUrl(req);
		const last = found.rows.at(-1);
		sendFhir(res, 200, {
			resourceType: 'Bundle',
			type: 'searchset',
			total: found.total,
			link: [
				{ relation: 'self', url: `${base}${req.originalUrl}` },
				...(found.hasNext && last ? [{ relation: 'next', url: nextUrl(req, base, encodeCursor(last.id)) }] : []),
			],
			...(found.rows.length > 0
				? {
						entry: found.rows.map((row) => ({
							fullUrl: `${base}${path}/${row.id}`,
							resource: appointmentToFhir(row),
							search: { mode: 'match' },
						})),
					}
				: {}),
		});
	});

	app.get(`${path}/:id`, guard, async (req, res) => {
		const actor = actorOrForbid(res);
		if (!actor) return;
		const id = ResourceId.safeParse(req.params['id']);
		const row = id.success ? await reads.findAppointment(id.data.toLowerCase()) : undefined;
		// Outside the compartment is "not found" too, so a token cannot probe for other ids.
		if (!row || !mayRead(actor, row)) return sendOutcome(res, 404, 'Appointment not found.');
		sendFhir(res, 200, appointmentToFhir(row), { ETag: etagOf(row.version) });
	});

	app.post(path, guard, async (req, res) => {
		const actor = actorOrForbid(res);
		if (!actor) return;
		if (actor.kind !== 'patient') return sendOutcome(res, 403, 'Only a patient books an Appointment.');
		const body = z.safeParse(AppointmentBody, req.body);
		if (!body.success) return sendOutcome(res, 400, 'Invalid Appointment resource.', issuePaths(body.error));
		const { patientId, stationId } = participantsOf(body.data);
		// The server assigns the id, and a patient never chooses their own urgency or the end of a Slot.
		const refused = [
			...(body.data.id === undefined ? [] : ['id']),
			...(body.data.status === 'proposed' || body.data.status === 'booked' ? [] : ['status']),
			...(body.data.priority === undefined || body.data.priority === DEFAULT_TRIAGE_URGENCY ? [] : ['priority']),
			...(isSlotEnd(body.data.end, new Date(body.data.start)) ? [] : ['end']),
		];
		if (refused.length > 0) return sendOutcome(res, 400, 'Invalid Appointment resource.', refused);
		// The Patient comes from the token. A body that names another one is refused, never trusted.
		if (patientId !== actor.patientId)
			return sendOutcome(res, 403, 'An Appointment can only be booked for yourself.', ['participant']);
		const request = z.safeParse(bookAppointmentRequest(scheduling.now), {
			stationId,
			start: body.data.start,
			reason: body.data.reasonCode[0]!.text,
		});
		if (!request.success) {
			const elements = fieldErrors(request.error).map((error) => ELEMENT_OF_FIELD[error.field] ?? error.field);
			return sendOutcome(res, 400, 'Invalid Appointment resource.', elements);
		}
		if (!scheduling.stationIds.has(stationId))
			return sendOutcome(res, 400, 'Invalid Appointment resource.', ['participant']);
		try {
			const row = await bookAppointment(store, {
				patientId: actor.patientId,
				stationId,
				start: new Date(request.data.start),
				reason: request.data.reason,
				status: body.data.status === 'proposed' ? 'proposed' : 'booked',
			});
			sendFhir(res, 201, appointmentToFhir(row), { Location: `${path}/${row.id}`, ETag: etagOf(row.version) });
		} catch (error) {
			if (!sendSchedulingError(res, error, true)) throw error;
		}
	});

	app.put(`${path}/:id`, guard, async (req, res) => {
		const actor = actorOrForbid(res);
		if (!actor) return;
		const id = ResourceId.safeParse(req.params['id']);
		if (!id.success) return sendOutcome(res, 404, 'Appointment not found.');
		const ifMatch = parseIfMatch(req.get('if-match'));
		if (ifMatch.kind === 'missing') {
			return sendOutcome(res, 428, 'An update must send If-Match with the ETag of the version it replaces.');
		}
		if (ifMatch.kind === 'invalid') return sendOutcome(res, 400, 'If-Match is not * or a list of entity-tags.');
		const body = z.safeParse(AppointmentBody, req.body);
		const appointmentId = id.data.toLowerCase();
		if (!body.success || (body.data.id !== undefined && body.data.id.toLowerCase() !== appointmentId)) {
			return sendOutcome(res, 400, 'Invalid Appointment resource.', body.success ? ['id'] : issuePaths(body.error));
		}
		const stored = await reads.findAppointment(appointmentId);
		if (!stored || !mayRead(actor, stored)) return sendOutcome(res, 404, 'Appointment not found.');
		// An update moves the status and, for a clinician, the triage urgency. Who, where, when and why are fixed once booked.
		const { patientId, stationId } = participantsOf(body.data);
		const changed = [
			...(patientId === stored.patientId && stationId === stored.stationId ? [] : ['participant']),
			...(sameInstant(body.data.start, stored.start) ? [] : ['start']),
			...(body.data.reasonCode[0]!.text === stored.reason ? [] : ['reasonCode']),
			...(isSlotEnd(body.data.end, stored.start) ? [] : ['end']),
		];
		if (changed.length > 0)
			return sendOutcome(res, 400, 'Only the status and the priority of an Appointment can change.', changed);
		try {
			const updated = await changeStatus(store, {
				actor,
				appointmentId,
				to: body.data.status,
				match: ifMatch,
				...(body.data.priority === undefined ? {} : { triageUrgency: body.data.priority }),
				now: scheduling.now(),
			});
			sendFhir(res, 200, appointmentToFhir(updated), { ETag: etagOf(updated.version) });
		} catch (error) {
			if (!sendSchedulingError(res, error, true)) throw error;
		}
	});
}
