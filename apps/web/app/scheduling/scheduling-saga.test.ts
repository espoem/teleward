// @vitest-environment node
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAppStore } from '~/store';
import type { SchedulingDeps } from './scheduling-saga';
import {
	bookRequested,
	callNextRequested,
	joinRequested,
	patientWatchRequested,
	patientWatchStopped,
	stationWatchRequested,
	stationWatchStopped,
} from './scheduling-slice';

// The real store and the real saga against a real HTTP server that speaks the api's WaitingRoom protocol.

const TOKEN = 'header.payload.signature';
const IDS = {
	mine: '01a22b73-dd82-7b25-b92e-b9854e13d7be',
	other: '01a22b73-dd83-7b25-b92e-b9854e13d7be',
	patient: '01a22b73-dd00-796d-b644-ef3f8547f037',
	encounter: '01a22b73-dd84-7b25-b92e-b9854e13d7be',
};
const AT = '2026-12-03T09:00:00.000Z';

interface Seen {
	method: string;
	url: string;
	authorization: string | undefined;
	lastEventId: string | undefined;
	body: string;
}

let server: Server;
let streams: { url: string; req: IncomingMessage; res: ServerResponse }[];
let seen: Seen[];
let answers: Map<string, { status: number; body?: unknown }>;
let token: string | undefined;
let app: ReturnType<typeof createAppStore>;

const deps = (): SchedulingDeps => ({
	apiBase: () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
	accessToken: () => token,
	backoff: { initialDelay: 10, maxDelay: 20 },
	requestTimeoutMs: 500,
});

const state = () => app.store.getState().scheduling;

async function until(predicate: () => boolean, what: string) {
	const deadline = Date.now() + 5000;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

const send = (index: number, id: number, event: string, data: unknown) =>
	streams[index]!.res.write(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

const queueEntry = (appointmentId: string, patientName: string) => ({
	appointmentId,
	patientId: IDS.patient,
	patientName,
	urgency: 3,
	arrivedAt: AT,
});

beforeEach(async () => {
	streams = [];
	seen = [];
	answers = new Map();
	token = TOKEN;
	server = createServer((req, res) => {
		let body = '';
		req.on('data', (chunk) => (body += chunk));
		req.on('end', () => {
			const url = req.url ?? '';
			seen.push({
				method: req.method ?? '',
				url,
				authorization: req.headers.authorization,
				lastEventId: req.headers['last-event-id'] as string | undefined,
				body,
			});
			if (url.endsWith('/events')) {
				res.writeHead(200, { 'content-type': 'text/event-stream' });
				res.write('retry: 3000\n\n');
				streams.push({ url, req, res });
				return;
			}
			const answer = answers.get(`${req.method} ${url.split('?')[0]}`);
			if (!answer) return void res.writeHead(404).end();
			if (answer.body === undefined) return void res.writeHead(answer.status).end();
			res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body));
		});
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	app = createAppStore(undefined, undefined, deps());
});

afterEach(async () => {
	app.stop();
	for (const stream of streams) stream.res.destroy();
	server.closeAllConnections();
	await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('booking', () => {
	it('books with the token, never a patient, then reloads the appointments', async () => {
		answers.set('POST /appointments', {
			status: 201,
			body: {
				id: IDS.mine,
				stationId: 'icu-1',
				start: AT,
				end: '2026-12-03T09:30:00.000Z',
				status: 'booked',
				reason: 'Chest pain',
			},
		});
		answers.set('GET /fhir/Appointment', {
			status: 200,
			body: {
				entry: [{ resource: { id: IDS.mine, status: 'booked', start: AT, reasonCode: [{ text: 'Chest pain' }] } }],
			},
		});
		app.store.dispatch(bookRequested({ stationId: 'icu-1', start: AT, reason: 'Chest pain' }));
		await until(() => state().appointments.phase === 'ready', 'the appointments');
		expect(state().booking.phase).toBe('booked');
		expect(state().appointments.rows).toEqual([{ id: IDS.mine, status: 'booked', start: AT, reason: 'Chest pain' }]);
		const post = seen.find((request) => request.method === 'POST')!;
		expect(post.authorization).toBe(`Bearer ${TOKEN}`);
		expect(JSON.parse(post.body)).toEqual({ stationId: 'icu-1', start: AT, reason: 'Chest pain' });
	});

	it.each([
		[409, 'slot-taken', [{ field: 'start', code: 'slot-taken' }]],
		[400, 'rejected', [{ field: 'reason', code: 'too-short' }]],
		[503, 'unavailable', []],
	])('turns a %i answer into the failure %s', async (status, failure, errors) => {
		answers.set('POST /appointments', { status, body: { type: 'about:blank', title: 'x', status, errors } });
		app.store.dispatch(bookRequested({ stationId: 'icu-1', start: AT, reason: 'Chest pain' }));
		await until(() => state().booking.phase === 'failed', 'the failure');
		expect(state().booking.failure).toBe(failure);
		expect(state().booking.fieldErrors).toEqual(errors);
	});

	it('fails without a request when nobody is signed in', async () => {
		token = undefined;
		app.store.dispatch(bookRequested({ stationId: 'icu-1', start: AT, reason: 'Chest pain' }));
		await until(() => state().booking.phase === 'failed', 'the failure');
		expect(seen).toHaveLength(0);
	});
});

describe('the patient stream', () => {
	it('loads the snapshot, skips what the snapshot already shows, applies newer events and resumes after a loss', async () => {
		answers.set(`GET /appointments/${IDS.mine}/waiting-room`, {
			status: 200,
			body: { seq: 5, appointmentId: IDS.mine, status: 'waiting', position: 3 },
		});
		app.store.dispatch(patientWatchRequested({ appointmentId: IDS.mine }));
		await until(() => state().patient.status === 'waiting', 'the snapshot');
		expect(state().patient.position).toBe(3);
		expect(state().patient.connection).toBe('live');
		const open = seen.find((request) => request.url.endsWith('/events'))!;
		expect(open.authorization).toBe(`Bearer ${TOKEN}`);
		expect(open.url).not.toContain(TOKEN);
		expect(open.lastEventId).toBeUndefined();

		send(0, 5, 'position', { appointmentId: IDS.mine, position: 4 });
		send(0, 6, 'position', { appointmentId: IDS.mine, position: 2 });
		await until(() => state().patient.position === 2, 'the newer position');
		expect(state().announcement).toMatchObject({ kind: 'position', position: 2 });

		streams[0]!.res.end();
		await until(() => streams.length === 2, 'the reconnect');
		await until(() => seen.filter((request) => request.url.endsWith('/events')).length === 2, 'the second request');
		expect(seen.filter((request) => request.url.endsWith('/events'))[1]!.lastEventId).toBe('6');
		send(1, 7, 'called', { appointmentId: IDS.mine, encounterId: IDS.encounter });
		await until(() => state().patient.status === 'called', 'the call');
		expect(state().patient.encounterId).toBe(IDS.encounter);

		app.store.dispatch(patientWatchStopped());
		await until(
			() => streams[1]!.res.closed || streams[1]!.res.destroyed || streams[1]!.req.destroyed,
			'the stream to close',
		);
		expect(state().patient.appointmentId).toBeUndefined();
	});

	it('shows the position the join answered', async () => {
		answers.set(`POST /appointments/${IDS.mine}/waiting-room`, {
			status: 200,
			body: { seq: 9, appointmentId: IDS.mine, status: 'waiting', position: 1 },
		});
		app.store.dispatch(joinRequested({ appointmentId: IDS.mine }));
		await until(() => state().patient.status === 'waiting', 'the join');
		expect(state().patient).toMatchObject({ position: 1, joining: false, failed: false });
	});

	it('stops retrying when the api refuses the stream', async () => {
		token = TOKEN;
		answers.set(`GET /appointments/${IDS.mine}/waiting-room`, { status: 404 });
		app.store.dispatch(patientWatchRequested({ appointmentId: IDS.mine }));
		await until(() => state().patient.failed, 'the failed snapshot');
		expect(state().patient.status).toBeUndefined();
	});
});

describe('the Station stream and call next', () => {
	it('follows the queue and names the patient called, from the stream or from the call', async () => {
		answers.set('GET /stations/icu-1/waiting-room', {
			status: 200,
			body: { seq: 2, stationId: 'icu-1', queue: [queueEntry(IDS.mine, 'Eva Nováková')] },
		});
		app.store.dispatch(stationWatchRequested({ stationId: 'icu-1' }));
		await until(() => state().station.loaded, 'the queue');
		expect(state().station.queue.map((entry) => entry.patientName)).toEqual(['Eva Nováková']);

		send(0, 3, 'queue', {
			stationId: 'icu-1',
			queue: [queueEntry(IDS.mine, 'Eva Nováková'), queueEntry(IDS.other, 'Jan Novák')],
		});
		await until(() => state().station.queue.length === 2, 'the longer queue');
		expect(state().announcement).toMatchObject({ kind: 'queue', waiting: 2 });

		send(0, 4, 'called', {
			stationId: 'icu-1',
			appointmentId: IDS.mine,
			patientId: IDS.patient,
			encounterId: IDS.encounter,
			calledAt: AT,
		});
		send(0, 5, 'queue', { stationId: 'icu-1', queue: [queueEntry(IDS.other, 'Jan Novák')] });
		await until(() => state().station.queue.length === 1, 'the shorter queue');
		expect(state().station.lastCalled).toEqual({ appointmentId: IDS.mine, name: 'Eva Nováková' });

		answers.set('POST /stations/icu-1/waiting-room/call-next', { status: 204 });
		app.store.dispatch(callNextRequested({ stationId: 'icu-1' }));
		await until(() => state().announcement?.kind === 'nobodyWaiting', 'the empty answer');
		expect(state().station.calling).toBe(false);

		answers.set('POST /stations/icu-1/waiting-room/call-next', {
			status: 200,
			body: { appointmentId: IDS.other, patientId: IDS.patient, encounterId: IDS.encounter },
		});
		app.store.dispatch(callNextRequested({ stationId: 'icu-1' }));
		await until(() => state().station.lastCalled?.appointmentId === IDS.other, 'the call');
		expect(state().station.lastCalled?.name).toBe('Jan Novák');
		app.store.dispatch(stationWatchStopped());
	});

	it('reports a failed call', async () => {
		answers.set('POST /stations/icu-1/waiting-room/call-next', { status: 500 });
		app.store.dispatch(callNextRequested({ stationId: 'icu-1' }));
		await until(() => state().station.failed, 'the failure');
		expect(state().station.calling).toBe(false);
	});
});
