import * as z from 'zod/mini';
import {
	APPOINTMENTS_PATH,
	appointmentWaitingRoomPath,
	BookedAppointment,
	callNextPath,
	CalledPatient,
	FIELD_ERROR_CODES,
	PatientWaitingSnapshot,
	StationQueueSnapshot,
	stationWaitingRoomPath,
	type BookAppointmentRequest,
	type FieldError,
} from '@teleward/scheduling-protocol';
import { REQUEST_TIMEOUT_MS } from '~/graphql/persisted';

/** The api refused a request: its status and, for a rejected booking, the failing fields (never their values). */
export class ApiRefusal extends Error {
	constructor(
		readonly status: number,
		readonly fieldErrors: FieldError[] = [],
	) {
		super(`The api answered ${status}.`);
	}
}

const Problem = z.object({
	errors: z.optional(z.array(z.object({ field: z.string(), code: z.enum(FIELD_ERROR_CODES) })).check(z.maxLength(20))),
});

async function request(
	base: string,
	token: string,
	method: 'GET' | 'POST',
	path: string,
	body?: unknown,
	timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<unknown> {
	const response = await fetch(`${base}${path}`, {
		method,
		headers: {
			authorization: `Bearer ${token}`,
			accept: 'application/json',
			...(body === undefined ? {} : { 'content-type': 'application/json' }),
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
		signal: AbortSignal.timeout(timeoutMs),
	});
	if (!response.ok) {
		const problem = await response.json().then(
			(json: unknown) => z.safeParse(Problem, json),
			() => undefined,
		);
		throw new ApiRefusal(response.status, problem?.success ? (problem.data.errors ?? []) : []);
	}
	return response.status === 204 ? undefined : response.json();
}

/** Books a Slot. The patient is the one of the token: the body names none. */
export async function bookAppointment(
	base: string,
	token: string,
	input: BookAppointmentRequest,
	timeoutMs?: number,
): Promise<BookedAppointment> {
	return z.parse(BookedAppointment, await request(base, token, 'POST', APPOINTMENTS_PATH, input, timeoutMs));
}

/** One of the patient's Appointments, as the FHIR search returns it (the elements the page shows). */
const MyAppointment = z.object({
	id: z.uuid(),
	status: z.enum(['proposed', 'booked', 'arrived', 'fulfilled', 'cancelled', 'noshow']),
	start: z.iso.datetime(),
	reasonCode: z.array(z.object({ text: z.string() })).check(z.length(1)),
});
export type MyAppointment = {
	id: string;
	status: z.infer<typeof MyAppointment>['status'];
	start: string;
	reason: string;
};

const AppointmentBundle = z.object({
	entry: z.optional(z.array(z.object({ resource: MyAppointment })).check(z.maxLength(100))),
});

/** The patient's upcoming and current Appointments, soonest first. */
export async function fetchMyAppointments(base: string, token: string, timeoutMs?: number): Promise<MyAppointment[]> {
	const query = new URLSearchParams({ status: 'proposed,booked,arrived', _count: '50' });
	const bundle = z.parse(
		AppointmentBundle,
		await request(base, token, 'GET', `/fhir/Appointment?${query}`, undefined, timeoutMs),
	);
	return (bundle.entry ?? [])
		.map(({ resource }) => ({
			id: resource.id,
			status: resource.status,
			start: resource.start,
			reason: resource.reasonCode[0]!.text,
		}))
		.toSorted((a, b) => a.start.localeCompare(b.start));
}

/** Arrives and joins the WaitingRoom; the answer is the patient's position. */
export async function joinWaitingRoom(base: string, token: string, appointmentId: string, timeoutMs?: number) {
	return z.parse(
		PatientWaitingSnapshot,
		await request(base, token, 'POST', appointmentWaitingRoomPath(appointmentId), undefined, timeoutMs),
	);
}

export async function fetchPatientSnapshot(base: string, token: string, appointmentId: string, timeoutMs?: number) {
	return z.parse(
		PatientWaitingSnapshot,
		await request(base, token, 'GET', appointmentWaitingRoomPath(appointmentId), undefined, timeoutMs),
	);
}

export async function fetchStationSnapshot(base: string, token: string, stationId: string, timeoutMs?: number) {
	return z.parse(
		StationQueueSnapshot,
		await request(base, token, 'GET', stationWaitingRoomPath(stationId), undefined, timeoutMs),
	);
}

/** Calls the next patient. Resolves `undefined` when nobody waits (the api answers 204). */
export async function callNext(base: string, token: string, stationId: string, timeoutMs?: number) {
	const body = await request(base, token, 'POST', callNextPath(stationId), undefined, timeoutMs);
	return body === undefined ? undefined : z.parse(CalledPatient, body);
}
