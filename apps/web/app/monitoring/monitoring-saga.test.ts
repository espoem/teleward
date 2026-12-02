// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAppStore } from '~/store';
import type { MonitoringDeps } from './monitoring-saga';
import {
	acknowledgeRequested,
	selectAlerts,
	selectOpenAlertCount,
	watchRequested,
	watchStopped,
} from './monitoring-slice';

// The real store and the real saga against a real HTTP server that speaks the api's SSE and GraphQL protocol.
// Nothing is replaced: fetch, the parser and the reconnect backoff are the production ones.

const document = (name: string) => readFileSync(new URL(`../graphql/${name}.graphql`, import.meta.url), 'utf8');
const hashOf = (name: string) => createHash('sha256').update(document(name)).digest('hex');
const TOKEN = 'header.payload.signature';
const IDS = {
	alert: '01a22b73-dd82-7b25-b92e-b9854e13d7be',
	older: '01a22b73-0000-7b25-b92e-b9854e13d7be',
	second: '01a22b73-dd83-7b25-b92e-b9854e13d7be',
	obs: '01a22b73-dd7c-796d-b644-ef3f8547f037',
	patient: '01a22b73-dd00-796d-b644-ef3f8547f037',
};
const AT = '2026-11-30T08:00:00.000Z';

const row = (id: string, severity: 'warning' | 'critical', acknowledgedBy: string | null = null) => ({
	id,
	stationId: 'icu-1',
	observationId: IDS.obs,
	severity,
	code: 'Heart rate',
	value: '150',
	unit: 'bpm',
	acknowledgedBy,
	acknowledgedAt: acknowledgedBy ? AT : null,
	createdAt: AT,
});

const raised = (alertId: string, severity: 'warning' | 'critical' = 'critical') => ({
	alertId,
	stationId: 'icu-1',
	observationId: IDS.obs,
	severity,
	code: 'Heart rate',
	value: '150',
	unit: 'bpm',
	createdAt: AT,
});

let server: Server;
let streams: { req: IncomingMessage; res: ServerResponse }[];
let graphqlCalls: { hash: string; variables: Record<string, unknown>; authorization: string | undefined }[];
let streamStatus: number;
let alertRows: ReturnType<typeof row>[];
let graphqlFails: boolean;
let graphqlHangs: boolean;
let token: string | undefined;
let app: ReturnType<typeof createAppStore>;

const deps = (): MonitoringDeps => ({
	apiBase: () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
	accessToken: () => token,
	backoff: { initialDelay: 10, maxDelay: 20 },
	requestTimeoutMs: 200,
});

const state = () => app.store.getState().monitoring;

async function until(predicate: () => boolean, what: string) {
	const deadline = Date.now() + 5000;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

const frame = (id: number, alertId: string, value: string) =>
	`id: ${id}\nevent: alert.raised\ndata: ${JSON.stringify({ ...raised(alertId), value })}\n\n`;

const send = (index: number, message: { id?: number; event: string; data: unknown }) =>
	streams[index]!.res.write(
		`${message.id === undefined ? '' : `id: ${message.id}\n`}event: ${message.event}\ndata: ${typeof message.data === 'string' ? message.data : JSON.stringify(message.data)}\n\n`,
	);

beforeEach(async () => {
	streams = [];
	graphqlCalls = [];
	streamStatus = 200;
	alertRows = [row(IDS.older, 'warning')];
	graphqlFails = false;
	graphqlHangs = false;
	token = TOKEN;
	server = createServer((req, res) => {
		if (req.url?.startsWith('/stations/icu-1/events')) {
			if (streamStatus !== 200) {
				streams.push({ req, res });
				res.writeHead(streamStatus).end();
				return;
			}
			res.writeHead(200, { 'content-type': 'text/event-stream' });
			res.write('retry: 3000\n\n');
			streams.push({ req, res });
			return;
		}
		if (req.url === '/graphql' && req.method === 'POST') {
			let body = '';
			req.on('data', (chunk) => (body += chunk));
			req.on('end', () => {
				const parsed = JSON.parse(body) as {
					extensions: { persistedQuery: { sha256Hash: string } };
					variables: Record<string, unknown>;
				};
				const hash = parsed.extensions.persistedQuery.sha256Hash;
				graphqlCalls.push({ hash, variables: parsed.variables, authorization: req.headers.authorization });
				if (graphqlFails) return void res.writeHead(500).end();
				if (graphqlHangs && hash === hashOf('acknowledge-alert')) return;
				res.writeHead(200, { 'content-type': 'application/json' });
				if (hash === hashOf('alerts')) res.end(JSON.stringify({ data: { alerts: alertRows } }));
				else if (hash === hashOf('acknowledge-alert')) {
					res.end(
						JSON.stringify({
							data: { acknowledgeAlert: { id: parsed.variables['id'], acknowledgedBy: 'user-1', acknowledgedAt: AT } },
						}),
					);
				} else res.end(JSON.stringify({ errors: [{ message: 'unknown' }] }));
			});
			return;
		}
		res.writeHead(404).end();
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	app = createAppStore(undefined, deps());
});

afterEach(async () => {
	app.store.dispatch(watchStopped());
	app.stop();
	for (const { res } of streams) res.destroy();
	await new Promise<void>((resolve) => server.close(() => resolve()));
});

const watch = async () => {
	app.store.dispatch(watchRequested({ stationId: 'icu-1' }));
	await until(() => state().connection === 'live', 'the stream to open');
};

describe('the live feed', () => {
	// Round 2, item 2: a network chunk holds several events, and each raised Alert must reach the screen reader.
	it('queues an announcement for each of two raised Alerts that arrive in one chunk', async () => {
		await watch();
		streams[0]!.res.write(frame(1, IDS.alert, '151') + frame(2, IDS.second, '172'));
		await until(() => state().announcements.length === 2, 'both announcements');
		expect(state().announcements.map((announcement) => announcement.kind === 'raised' && announcement.value)).toEqual([
			'151',
			'172',
		]);
	});

	it('sends the token in the Authorization header, never in the URL, and loads the Alerts once open', async () => {
		await watch();
		expect(streams[0]!.req.headers.authorization).toBe(`Bearer ${TOKEN}`);
		expect(streams[0]!.req.url).toBe('/stations/icu-1/events');
		expect(streams[0]!.req.headers['last-event-id']).toBeUndefined();
		await until(() => selectAlerts(app.store.getState() as never).length === 1, 'the Alert list');
		expect(graphqlCalls[0]).toMatchObject({
			hash: hashOf('alerts'),
			variables: { stationId: 'icu-1' },
			authorization: `Bearer ${TOKEN}`,
		});
	});

	it('turns Observations into vitals, raised Alerts into the list and an announcement, acknowledgements into state', async () => {
		await watch();
		send(0, {
			id: 1,
			event: 'observation',
			data: {
				stationId: 'icu-1',
				observationId: IDS.obs,
				patientId: IDS.patient,
				code: 'Heart rate',
				value: '150',
				unit: 'bpm',
				effectiveAt: AT,
				severity: 'critical',
			},
		});
		send(0, { id: 2, event: 'alert.raised', data: raised(IDS.alert) });
		await until(() => state().alerts[IDS.alert] !== undefined, 'the raised Alert');
		expect(state().vitals.hr).toEqual({
			code: 'Heart rate',
			value: '150',
			unit: 'bpm',
			effectiveAt: AT,
			severity: 'critical',
		});
		expect(state().announcements.at(-1)).toMatchObject({ kind: 'raised', severity: 'critical', value: '150' });
		expect(selectOpenAlertCount(app.store.getState())).toBe(2);
		send(0, {
			id: 3,
			event: 'alert.acknowledged',
			data: { alertId: IDS.alert, stationId: 'icu-1', acknowledgedBy: 'user-9', acknowledgedAt: AT },
		});
		await until(() => state().alerts[IDS.alert]?.acknowledgedBy === 'user-9', 'the acknowledgement');
		expect(selectOpenAlertCount(app.store.getState())).toBe(1);
	});

	it('resumes with Last-Event-ID after the connection drops and ignores events it already has', async () => {
		await watch();
		send(0, { id: 7, event: 'alert.raised', data: raised(IDS.alert) });
		await until(() => state().alerts[IDS.alert] !== undefined, 'the Alert');
		streams[0]!.res.destroy();
		await until(() => streams.length === 2, 'the reconnection');
		expect(streams[1]!.req.headers['last-event-id']).toBe('7');
		await until(() => state().connection === 'live', 'the stream to be live again');
		const announced = state().announcementKey;
		// A replay that overlaps what the client has: seq 7 again, then a new one.
		send(1, { id: 7, event: 'alert.raised', data: raised(IDS.alert) });
		send(1, {
			id: 8,
			event: 'alert.acknowledged',
			data: { alertId: IDS.alert, stationId: 'icu-1', acknowledgedBy: 'user-2', acknowledgedAt: AT },
		});
		await until(() => state().alerts[IDS.alert]?.acknowledgedBy === 'user-2', 'the replayed acknowledgement');
		expect(state().announcementKey).toBe(announced);
		expect(selectAlerts(app.store.getState() as never)).toHaveLength(2);
		// The Alert list is read once: a reconnection that resumes does not reload it.
		expect(graphqlCalls.filter((call) => call.hash === hashOf('alerts'))).toHaveLength(1);
	});

	it('reloads the Alerts when the server says it cannot replay (reset) and resumes from the reset position', async () => {
		await watch();
		await until(() => graphqlCalls.length === 1, 'the first load');
		alertRows = [row(IDS.older, 'warning'), row(IDS.alert, 'critical')];
		send(0, { id: 40, event: 'reset', data: { reason: 'replay-window' } });
		await until(() => state().alerts[IDS.alert] !== undefined, 'the reloaded Alert');
		expect(graphqlCalls).toHaveLength(2);
		streams[0]!.res.destroy();
		await until(() => streams.length === 2, 'the reconnection');
		expect(streams[1]!.req.headers['last-event-id']).toBe('40');
	});

	it('skips events that are malformed and keeps reading', async () => {
		await watch();
		send(0, { id: 1, event: 'alert.raised', data: 'not json' });
		send(0, { id: 2, event: 'unknown', data: '{}' });
		send(0, { event: 'alert.raised', data: raised(IDS.alert) });
		send(0, { id: 3, event: 'alert.raised', data: { ...raised(IDS.alert), severity: 'normal' } });
		send(0, { id: 4, event: 'alert.raised', data: raised(IDS.alert, 'warning') });
		await until(() => state().alerts[IDS.alert] !== undefined, 'the valid Alert');
		expect(state().alerts[IDS.alert]!.severity).toBe('warning');
	});

	it('shows a failed Alert list without stopping the stream', async () => {
		graphqlFails = true;
		await watch();
		await until(() => state().alertsLoadFailed, 'the failure');
		send(0, { id: 1, event: 'alert.raised', data: raised(IDS.alert) });
		await until(() => state().alerts[IDS.alert] !== undefined, 'a streamed Alert');
		expect(state().connection).toBe('live');
	});

	it('goes offline and does not retry when the api refuses the token', async () => {
		streamStatus = 401;
		app.store.dispatch(watchRequested({ stationId: 'icu-1' }));
		await until(() => state().connection === 'offline', 'offline');
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(streams).toHaveLength(1);
	});

	it('retries with backoff on a server error', async () => {
		streamStatus = 503;
		app.store.dispatch(watchRequested({ stationId: 'icu-1' }));
		await until(() => streams.length >= 3, 'three attempts');
		expect(state().connection).toBe('reconnecting');
		streamStatus = 200;
		await until(() => state().connection === 'live', 'recovery');
	});

	it('opens no stream without a token', async () => {
		token = undefined;
		app.store.dispatch(watchRequested({ stationId: 'icu-1' }));
		await until(() => state().connection === 'offline', 'offline');
		expect(streams).toHaveLength(0);
	});

	it('opens one stream however often a Station is requested, and closes it when the watch stops', async () => {
		app.store.dispatch(watchRequested({ stationId: 'icu-1' }));
		app.store.dispatch(watchRequested({ stationId: 'icu-1' }));
		await until(() => state().connection === 'live', 'live');
		expect(streams).toHaveLength(1);
		const closed = new Promise<void>((resolve) => streams[0]!.res.on('close', resolve));
		app.store.dispatch(watchStopped());
		await closed;
		expect(state().alerts).toEqual({});
	});
});

describe('acknowledging', () => {
	it('sends only the Alert id, marks it acknowledged and announces it', async () => {
		await watch();
		await until(() => state().alerts[IDS.older] !== undefined, 'the Alert list');
		app.store.dispatch(acknowledgeRequested({ id: IDS.older }));
		expect(state().pending[IDS.older]).toBe(true);
		await until(() => state().alerts[IDS.older]?.acknowledgedBy === 'user-1', 'the acknowledgement');
		expect(state().pending).toEqual({});
		expect(state().announcements.at(-1)).toMatchObject({ kind: 'acknowledged' });
		const call = graphqlCalls.find((candidate) => candidate.hash === hashOf('acknowledge-alert'));
		expect(call?.variables).toEqual({ id: IDS.older });
		expect(call?.authorization).toBe(`Bearer ${TOKEN}`);
	});

	it('clears the pending mark and announces the failure when the api refuses', async () => {
		await watch();
		await until(() => state().alerts[IDS.older] !== undefined, 'the Alert list');
		graphqlFails = true;
		app.store.dispatch(acknowledgeRequested({ id: IDS.older }));
		await until(() => state().announcements.at(-1)?.kind === 'acknowledgeFailed', 'the failure');
		expect(state().pending).toEqual({});
		expect(state().alerts[IDS.older]!.acknowledgedAt).toBeNull();
	});

	it('gives up on a hung request, clears the pending mark and announces the failure', async () => {
		await watch();
		await until(() => state().alerts[IDS.older] !== undefined, 'the Alert list');
		graphqlHangs = true;
		app.store.dispatch(acknowledgeRequested({ id: IDS.older }));
		expect(state().pending[IDS.older]).toBe(true);
		await until(() => state().announcements.at(-1)?.kind === 'acknowledgeFailed', 'the failure');
		expect(state().pending).toEqual({});
	});

	it('fails without a token instead of sending a request', async () => {
		token = undefined;
		app.store.dispatch(acknowledgeRequested({ id: IDS.older }));
		await until(() => state().announcements.at(-1)?.kind === 'acknowledgeFailed', 'the failure');
		expect(graphqlCalls).toHaveLength(0);
	});
});
