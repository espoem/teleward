import type { APIRequestContext, APIResponse } from '@playwright/test';
import { Client } from 'pg';
import * as z from 'zod/mini';
import { localDatabaseConfig } from '../../../scripts/local-database.ts';
import { apiUrl } from './env.ts';

export const STATION = 'icu-1';

// The api's own paths, written out: an e2e test names the wire contract, it does not import the code under test.
const Id = z.object({ id: z.uuid() });
const Called = z.object({ encounterId: z.uuid() });
const pad = (n: number) => String(n).padStart(2, '0');
const used = new Set<string>();
const SLOT_MS = 30 * 60_000;

/**
 * A Slot no other test of this run uses, 3 to 80 days ahead, as the form offers it: the UTC half hour the api takes,
 * and the local calendar day the browser lists it under (whatever time zone the browser runs in).
 */
const SlotTakenBody = z.object({ errors: z.array(z.object({ code: z.string() })) });

export function freshSlot(): { day: string; instant: string } {
	for (;;) {
		const days = 3 + Math.floor(Math.random() * 77);
		const date = new Date(
			Math.ceil((Date.now() + days * 86_400_000 + Math.floor(Math.random() * 48) * SLOT_MS) / SLOT_MS) * SLOT_MS,
		);
		const instant = date.toISOString();
		if (!used.has(instant)) {
			used.add(instant);
			return { day: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`, instant };
		}
	}
}

export async function withDatabase<T>(run: (client: Client) => Promise<T>): Promise<T> {
	const url = process.env['DATABASE_URL'];
	if (!url) throw new Error('DATABASE_URL must point at the database the api uses');
	const client = new Client(localDatabaseConfig(url));
	await client.connect();
	try {
		return await run(client);
	} finally {
		await client.end();
	}
}

/** Closes what earlier runs left open at the Station, so the queue starts empty and Slots are free. */
export const closeOpenAppointments = (): Promise<unknown> =>
	withDatabase((client) =>
		client.query(
			"UPDATE scheduling_appointments SET status = 'cancelled', version = version + 1 WHERE station_id = $1 AND status IN ('proposed', 'booked', 'arrived')",
			[STATION],
		),
	);

/** Ends every in-progress consultation of the Station, so the grid shows only the patient tile a test opens. */
export const finishConsultations = (): Promise<unknown> =>
	withDatabase((client) =>
		client.query(
			"UPDATE clinical_encounters SET status = 'finished' WHERE status = 'in-progress' AND appointment_id IN (SELECT id FROM scheduling_appointments WHERE station_id = $1)",
			[STATION],
		),
	);

/** Ends one consultation, as the doctor closing the Encounter does. */
export const finishConsultation = (encounterId: string): Promise<unknown> =>
	withDatabase((client) =>
		client.query("UPDATE clinical_encounters SET status = 'finished' WHERE id = $1", [encounterId]),
	);

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

/** The patient books a Slot and arrives; returns the Appointment id. */
/** A 409 whose problem body names the `slot-taken` code: the only answer a retry with another Slot can fix. */
export async function isSlotTaken(response: APIResponse): Promise<boolean> {
	if (response.status() !== 409) return false;
	const body: unknown = await response.json().catch(() => undefined);
	const errors = z.safeParse(SlotTakenBody, body);
	return errors.success && errors.data.errors.some((error) => error.code === 'slot-taken');
}

export async function bookAndArrive(request: APIRequestContext, patientToken: string): Promise<string> {
	// A Slot that an earlier run (or another worker) booked answers 409 with the `slot-taken` code: take another, a few
	// times. Any other answer, a 409 for another reason included, fails at once.
	let booked: APIResponse | undefined;
	for (let attempt = 0; attempt < 5; attempt += 1) {
		booked = await request.post(`${apiUrl}/appointments`, {
			headers: auth(patientToken),
			data: { stationId: STATION, start: freshSlot().instant, reason: 'Webcam consultation check' },
		});
		if (!(await isSlotTaken(booked))) break;
	}
	if (booked?.status() !== 201) throw new Error(`booking answered ${booked?.status()}: ${await booked?.text()}`);
	const appointmentId = z.parse(Id, await booked.json()).id;
	const joined = await request.post(`${apiUrl}/appointments/${appointmentId}/waiting-room`, {
		headers: auth(patientToken),
	});
	if (!joined.ok()) throw new Error(`joining answered ${joined.status()}`);
	return appointmentId;
}

/** A clinician of the Station calls the next patient, which opens the in-progress Encounter; returns its id. */
export async function callNextPatient(request: APIRequestContext, clinicianToken: string): Promise<string> {
	const called = await request.post(`${apiUrl}/stations/${STATION}/waiting-room/call-next`, {
		headers: auth(clinicianToken),
	});
	if (called.status() !== 200) throw new Error(`calling the next patient answered ${called.status()}`);
	return z.parse(Called, await called.json()).encounterId;
}
