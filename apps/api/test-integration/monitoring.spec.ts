import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
	type ClinicalStack,
	CLINICIAN,
	PATIENT,
	READ_ONLY_CLINICIAN,
	startClinicalStack,
} from './support/clinical-stack.js';
import { observationBody } from './support/observation-body.js';
import { openStream, type SseStream } from './support/sse-client.js';

const graphqlDocument = (name: string) =>
	readFileSync(new URL(`../../web/app/graphql/${name}.graphql`, import.meta.url), 'utf8');
const persisted = (name: string) => ({
	persistedQuery: { version: 1, sha256Hash: createHash('sha256').update(graphqlDocument(name)).digest('hex') },
});

const STATION = 'icu-1';
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

let stack: ClinicalStack;
/** A second api whose replay window holds only 3 events and whose heartbeat is fast, for the bound tests. */
let tight: ClinicalStack;
/** An api in development mode, which accepts arbitrary GraphQL operations. */
let development: ClinicalStack;
let doctor: string;
let doctorSub: string;
let patientId: string;
const open: SseStream[] = [];

beforeAll(async () => {
	[stack, tight, development] = await Promise.all([
		startClinicalStack(),
		startClinicalStack({ sse: { maxReplay: 3, heartbeatMs: 100, pollMs: 20, maxStreams: 3 } }),
		startClinicalStack({ development: true }),
	]);
	doctorSub = crypto.randomUUID();
	doctor = await stack.token(CLINICIAN, { sub: doctorSub });
	patientId = await createPatient(stack);
}, 120_000);

afterEach(() => {
	for (const stream of open.splice(0)) stream.close();
});

afterAll(async () => {
	await Promise.all([stack?.stop(), tight?.stop(), development?.stop()]);
});

async function createPatient(target: ClinicalStack): Promise<string> {
	const response = await fetch(`${target.base}/fhir/Patient`, {
		method: 'POST',
		headers: { ...bearer(await target.token(CLINICIAN)), 'content-type': 'application/fhir+json' },
		body: JSON.stringify({ resourceType: 'Patient', name: [{ text: 'Vitals Patient' }], birthDate: '1960-01-01' }),
	});
	return ((await response.json()) as { id: string }).id;
}

/** Posts an Observation the way a device gateway would; resolves with the FHIR response. */
async function observe(target: ClinicalStack, patient: string, code: string, value: string, unit?: string) {
	const response = await fetch(`${target.base}/fhir/Observation`, {
		method: 'POST',
		headers: { ...bearer(await target.token(CLINICIAN)), 'content-type': 'application/fhir+json' },
		body: JSON.stringify(observationBody(patient, code, value, unit)),
	});
	return { status: response.status, body: (await response.json()) as { id: string } };
}

async function connect(target: ClinicalStack, token: string, lastEventId?: string, station = STATION) {
	const opened = await openStream(target.base, station, {
		...bearer(token),
		...(lastEventId === undefined ? {} : { 'last-event-id': lastEventId }),
	});
	open.push(opened);
	return opened;
}

async function graphql(target: ClinicalStack, token: string, name: string, variables: object) {
	const response = await fetch(`${target.base}/graphql`, {
		method: 'POST',
		headers: { ...bearer(token), 'content-type': 'application/json' },
		body: JSON.stringify({ extensions: persisted(name), variables }),
	});
	return { status: response.status, body: (await response.json()) as any };
}

const seqOf = (events: { id?: string | undefined }[]) => events.map((event) => Number(event.id));

describe('SSE access (checklist C and L)', () => {
	it('answers 401 problem+json without a token and with a token only in the URL', async () => {
		const none = await fetch(`${stack.base}/stations/${STATION}/events`);
		expect(none.status).toBe(401);
		expect(none.headers.get('content-type')).toContain('application/problem+json');
		const inUrl = await fetch(`${stack.base}/stations/${STATION}/events?access_token=${doctor}&token=${doctor}`);
		expect(inUrl.status).toBe(401);
		expect((await fetch(`${stack.base}/stations/${STATION}/events`, { headers: bearer('not-a-jwt') })).status).toBe(
			401,
		);
	});

	it('refuses a patient token and a token with no clinician read scope', async () => {
		const patient = await stack.token(PATIENT, { patient: patientId });
		expect((await fetch(`${stack.base}/stations/${STATION}/events`, { headers: bearer(patient) })).status).toBe(403);
		const write = await stack.token('openid user/*.write');
		expect((await fetch(`${stack.base}/stations/${STATION}/events`, { headers: bearer(write) })).status).toBe(403);
	});

	it.each([['ICU-1'], ['-icu'], ['icu_1'], ['a'.repeat(65)], ['icu%0a1'], ['%00'], ['%C2%85'], ['%7f']])(
		'answers 404 for the station %j',
		async (station) => {
			const response = await fetch(`${stack.base}/stations/${station}/events`, { headers: bearer(doctor) });
			expect(response.status).toBe(404);
			await response.body?.cancel();
		},
	);

	// Header values cannot hold a newline or a control character, so the table holds what fetch can send.
	it.each([[''], [' '], ['01'], ['-1'], ['1.5'], ['1e3'], ['0x10'], ['+1'], ['abc'], ['9999999999999999'], ['1 2']])(
		'answers 400 for Last-Event-ID %j',
		async (value) => {
			const response = await fetch(`${stack.base}/stations/${STATION}/events`, {
				headers: { ...bearer(doctor), 'last-event-id': value },
			});
			expect(response.status).toBe(400);
			await response.body?.cancel();
		},
	);

	it('rate limits before it authenticates: a flood of bad tokens meets 429, not 401', async () => {
		const limited = await startClinicalStack({ rateLimitPerMinute: 2 });
		try {
			const statuses: number[] = [];
			for (let attempt = 0; attempt < 4; attempt++) {
				const response = await fetch(`${limited.base}/stations/${STATION}/events`, { headers: bearer('bad') });
				statuses.push(response.status);
				await response.body?.cancel();
			}
			expect(statuses).toEqual([401, 401, 429, 429]);
		} finally {
			await limited.stop();
		}
	}, 120_000);

	it('caps the open streams and answers 503 beyond the cap', async () => {
		const token = await tight.token(CLINICIAN);
		const streams = await Promise.all([1, 2, 3].map(() => connect(tight, token)));
		expect(streams.map((s) => s.status)).toEqual([200, 200, 200]);
		const refused = await fetch(`${tight.base}/stations/${STATION}/events`, { headers: bearer(token) });
		expect(refused.status).toBe(503);
		expect(refused.headers.get('retry-after')).toBe('5');
		await refused.body?.cancel();
	});
});

describe('live vitals and Alerts', () => {
	it('streams an Observation and the critical Alert it raises, then only an Observation for a normal reading', async () => {
		const live = await connect(stack, doctor);
		expect(live.status).toBe(200);
		expect(live.headers.get('content-type')).toContain('text/event-stream');
		const first = await observe(stack, patientId, 'Heart rate', '150');
		const second = await observe(stack, patientId, 'Heart rate', '72');
		expect(first.status).toBe(201);
		const events = await live.until(3);
		expect(events.map((event) => event.event)).toEqual(['observation', 'alert.raised', 'observation']);
		const seqs = seqOf(events);
		expect(seqs[1]).toBe(seqs[0]! + 1);
		expect(seqs[2]).toBe(seqs[1]! + 1);
		expect(JSON.parse(events[0]!.data)).toMatchObject({
			observationId: first.body.id,
			severity: 'critical',
			value: '150',
		});
		expect(JSON.parse(events[1]!.data)).toMatchObject({
			severity: 'critical',
			observationId: first.body.id,
			code: 'Heart rate',
		});
		expect(JSON.parse(events[2]!.data)).toMatchObject({ observationId: second.body.id, severity: 'normal' });
	});

	it('raises no Alert for a normal reading, an unknown vital or a value that is no number', async () => {
		const live = await connect(stack, doctor);
		await observe(stack, patientId, 'Heart rate', '80');
		await observe(stack, patientId, 'Blood glucose', '1');
		await observe(stack, patientId, 'Heart rate', 'n/a');
		await observe(stack, patientId, 'Heart rate', '0x1F');
		const events = await live.until(4);
		expect(events.map((event) => event.event)).toEqual(['observation', 'observation', 'observation', 'observation']);
		expect(events.map((event) => JSON.parse(event.data).severity)).toEqual(['normal', undefined, undefined, undefined]);
	});

	it('gives concurrent writers a gapless, duplicate-free sequence', async () => {
		const before = Number(
			(await stack.pool.query('SELECT coalesce(max(seq),0) AS m FROM monitoring_ward_events')).rows[0].m,
		);
		await Promise.all(
			Array.from({ length: 25 }, (_, index) => observe(stack, patientId, 'Heart rate', String(60 + index))),
		);
		const { rows } = await stack.pool.query(
			'SELECT seq FROM monitoring_ward_events WHERE station_id = $1 AND seq > $2 ORDER BY seq',
			[STATION, before],
		);
		const seqs = rows.map((row: { seq: string }) => Number(row.seq));
		expect(seqs).toHaveLength(25);
		expect(seqs).toEqual(Array.from({ length: 25 }, (_, index) => before + index + 1));
	});

	it('writes a heartbeat within 15 seconds on a default server, so an idle stream never meets the 60 s timeout', async () => {
		const quiet = await connect(stack, doctor);
		const started = Date.now();
		while (!quiet.comments.some((comment) => comment.includes('heartbeat')) && Date.now() < started + 20_000) {
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		expect(quiet.comments.some((comment) => comment.includes('heartbeat'))).toBe(true);
		// The 15 s configured maximum, with a second of slack for the poll and the scheduler.
		expect(Date.now() - started).toBeLessThanOrEqual(16_000);
		quiet.close();
	}, 30_000);

	it('sends heartbeats and a retry hint while the stream is quiet', async () => {
		const token = await tight.token(CLINICIAN);
		const quiet = await connect(tight, token);
		const deadline = Date.now() + 5000;
		while (quiet.comments.filter((comment) => comment.includes('heartbeat')).length < 2 && Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		expect(quiet.comments.filter((comment) => comment.includes('heartbeat')).length).toBeGreaterThanOrEqual(2);
	});
});

describe('Last-Event-ID replay', () => {
	it('replays exactly the events a client missed, in order, with no duplicates and no gap', async () => {
		const first = await connect(stack, doctor);
		await observe(stack, patientId, 'SpO2', '85');
		const seen = await first.until(2);
		first.close();
		const last = seqOf(seen).at(-1)!;
		// Missed while disconnected: a warning Alert and a normal reading.
		await observe(stack, patientId, 'SpO2', '90');
		await observe(stack, patientId, 'SpO2', '98');

		const resumed = await connect(stack, doctor, String(last));
		const replay = await resumed.until(3);
		expect(replay.map((event) => event.event)).toEqual(['observation', 'alert.raised', 'observation']);
		expect(seqOf(replay)).toEqual([last + 1, last + 2, last + 3]);
		// Live events continue from where the replay ended.
		await observe(stack, patientId, 'SpO2', '99');
		const next = await resumed.until(4);
		expect(Number(next[3]!.id)).toBe(last + 4);
	});

	it('replays nothing for the newest id and starts at the newest event for a new client', async () => {
		const marker = await observe(stack, patientId, 'Heart rate', '70');
		const { rows } = await stack.pool.query('SELECT max(seq) AS m FROM monitoring_ward_events WHERE station_id = $1', [
			STATION,
		]);
		const newest = Number(rows[0].m);
		const caughtUp = await connect(stack, doctor, String(newest));
		const fresh = await connect(stack, doctor);
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(caughtUp.events).toHaveLength(0);
		expect(fresh.events).toHaveLength(0);
		await observe(stack, patientId, 'Heart rate', '71');
		expect((await caughtUp.until(1))[0]!.id).toBe(String(newest + 1));
		expect((await fresh.until(1))[0]!.id).toBe(String(newest + 1));
		expect(marker.status).toBe(201);
	});

	it('tells a client behind the replay bound to reset, then streams from the reset position', async () => {
		const token = await tight.token(CLINICIAN);
		const tightPatient = await createPatient(tight);
		for (let index = 0; index < 5; index++) await observe(tight, tightPatient, 'Heart rate', String(70 + index));
		const { rows } = await tight.pool.query('SELECT max(seq) AS m FROM monitoring_ward_events WHERE station_id = $1', [
			STATION,
		]);
		const newest = Number(rows[0].m);
		const behind = await connect(tight, token, '0');
		const [reset] = await behind.until(1);
		expect(reset!.event).toBe('reset');
		expect(Number(reset!.id)).toBe(newest);
		expect(JSON.parse(reset!.data)).toEqual({ reason: 'replay-window' });
		await observe(tight, tightPatient, 'Heart rate', '75');
		expect((await behind.until(2))[1]!.id).toBe(String(newest + 1));
	});

	it('tells a client whose id is ahead of the log to reset to the newest event', async () => {
		const token = await tight.token(CLINICIAN);
		const ahead = await connect(tight, token, '999999');
		const [reset] = await ahead.until(1);
		expect(reset!.event).toBe('reset');
		expect(Number(reset!.id)).toBeLessThan(999999);
	});

	it('tells a client whose missed events aged out of the window to reset past the lost ones', async () => {
		const token = await tight.token(CLINICIAN);
		const tightPatient = await createPatient(tight);
		const { rows } = await tight.pool.query('SELECT max(seq) AS m FROM monitoring_ward_events WHERE station_id = $1', [
			STATION,
		]);
		const start = Number(rows[0].m);
		await observe(tight, tightPatient, 'Heart rate', '70');
		await observe(tight, tightPatient, 'Heart rate', '71');
		// Age the first missed event beyond the one-hour window.
		await tight.pool.query(
			"UPDATE monitoring_ward_events SET created_at = now() - interval '2 hours' WHERE station_id = $1 AND seq = $2",
			[STATION, start + 1],
		);
		const resumed = await connect(tight, token, String(start));
		const events = await resumed.until(2);
		expect(events.map((event) => event.event)).toEqual(['reset', 'observation']);
		expect(Number(events[0]!.id)).toBe(start + 1);
		expect(Number(events[1]!.id)).toBe(start + 2);
	});
});

describe('the replay window on the live tail (F8)', () => {
	it('does not deliver an event older than the window that appears behind the tail', async () => {
		const token = await tight.token(CLINICIAN);
		const tightPatient = await createPatient(tight);
		const live = await connect(tight, token);
		// The first event proves the tail is running.
		await observe(tight, tightPatient, 'Heart rate', '80');
		const [firstEvent] = await live.until(1);
		// A late writer commits an event stamped two hours ago, next in sequence.
		const { rows } = await tight.pool.query(
			`WITH next AS (UPDATE monitoring_ward_counters SET last_seq = last_seq + 1 WHERE station_id = $1 RETURNING last_seq)
			 INSERT INTO monitoring_ward_events (station_id, seq, event_type, payload, created_at)
			 SELECT $1, last_seq, 'observation', '{}', now() - interval '2 hours' FROM next RETURNING seq`,
			[STATION],
		);
		await observe(tight, tightPatient, 'Heart rate', '81');
		const events = await live.until(2);
		expect(Number(events[1]!.id)).toBe(Number(rows[0].seq) + 1);
		expect(seqOf(events)).toEqual([Number(firstEvent!.id), Number(rows[0].seq) + 1]);
	});
});

describe('acknowledge over GraphQL', () => {
	let alertId: string;

	beforeAll(async () => {
		const live = await connect(stack, doctor);
		await observe(stack, patientId, 'Respiratory rate', '40');
		const events = await live.until(2);
		alertId = JSON.parse(events[1]!.data).alertId;
		live.close();
	});

	it('lists the Station Alerts newest first for a clinician and refuses a patient token', async () => {
		const list = await graphql(stack, doctor, 'alerts', { stationId: STATION, first: 5 });
		expect(list.body.data.alerts[0]).toMatchObject({ id: alertId, severity: 'critical', acknowledgedBy: null });
		const patient = await graphql(stack, await stack.token(PATIENT, { patient: patientId }), 'alerts', {
			stationId: STATION,
		});
		expect(patient.body.errors[0].extensions.code).toBe('FORBIDDEN');
		expect(JSON.stringify(patient.body)).not.toContain(alertId);
		const bad = await graphql(stack, doctor, 'alerts', { stationId: 'ICU' });
		expect(bad.body.errors[0].extensions.code).toBe('BAD_USER_INPUT');
	});

	it('refuses to acknowledge without the write scope, with a bad id, and for an unknown Alert', async () => {
		const readOnly = await graphql(stack, await stack.token(READ_ONLY_CLINICIAN), 'acknowledge-alert', { id: alertId });
		expect(readOnly.body.errors[0].extensions.code).toBe('FORBIDDEN');
		const noSubject = await stack.token(CLINICIAN, { sub: undefined });
		expect((await graphql(stack, noSubject, 'acknowledge-alert', { id: alertId })).body.errors[0].extensions.code).toBe(
			'FORBIDDEN',
		);
		expect((await graphql(stack, doctor, 'acknowledge-alert', { id: 'nope' })).body.errors[0].extensions.code).toBe(
			'BAD_USER_INPUT',
		);
		const unknown = await graphql(stack, doctor, 'acknowledge-alert', { id: crypto.randomUUID() });
		expect(unknown.body.errors[0].extensions.code).toBe('NOT_FOUND');
		const unauthenticated = await fetch(`${stack.base}/graphql`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ extensions: persisted('acknowledge-alert'), variables: { id: alertId } }),
		});
		expect(unauthenticated.status).toBe(401);
		const { rows } = await stack.pool.query('SELECT acknowledged_by FROM monitoring_alerts WHERE id = $1', [alertId]);
		expect(rows[0].acknowledged_by).toBeNull();
	});

	it('records the verified user, streams the acknowledgement, and keeps the first acknowledger on a second press', async () => {
		const live = await connect(stack, doctor);
		const nurseSub = crypto.randomUUID();
		const first = await graphql(stack, doctor, 'acknowledge-alert', { id: alertId });
		expect(first.body.data.acknowledgeAlert).toMatchObject({ id: alertId, acknowledgedBy: doctorSub });
		const second = await graphql(stack, await stack.token(CLINICIAN, { sub: nurseSub }), 'acknowledge-alert', {
			id: alertId,
		});
		expect(second.body.data.acknowledgeAlert.acknowledgedBy).toBe(doctorSub);
		const [event] = await live.until(1);
		expect(event!.event).toBe('alert.acknowledged');
		expect(JSON.parse(event!.data)).toMatchObject({ alertId, acknowledgedBy: doctorSub });
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(live.events).toHaveLength(1);
		const { rows } = await stack.pool.query(
			'SELECT event_type, count(*)::int AS n FROM outbox WHERE aggregate_id = $1 GROUP BY event_type ORDER BY event_type',
			[alertId],
		);
		expect(rows).toEqual([
			{ event_type: 'monitoring.alert.acknowledged', n: 1 },
			{ event_type: 'monitoring.alert.raised', n: 1 },
		]);
	});

	it('lets only one of many simultaneous acknowledgers win', async () => {
		const live = await connect(stack, doctor);
		await observe(stack, patientId, 'Respiratory rate', '41');
		const [, raised] = await live.until(2);
		const id = JSON.parse(raised!.data).alertId as string;
		const subs = Array.from({ length: 8 }, () => crypto.randomUUID());
		const results = await Promise.all(
			subs.map(async (sub) => graphql(stack, await stack.token(CLINICIAN, { sub }), 'acknowledge-alert', { id })),
		);
		const winners = new Set(results.map((result) => result.body.data.acknowledgeAlert.acknowledgedBy));
		expect(winners.size).toBe(1);
		const { rows } = await stack.pool.query(
			"SELECT count(*)::int AS n FROM outbox WHERE aggregate_id = $1 AND event_type = 'monitoring.alert.acknowledged'",
			[id],
		);
		expect(rows[0].n).toBe(1);
	});

	it('refuses an acknowledgedBy argument: the user is never client supplied', async () => {
		const newest = await graphql(stack, doctor, 'alerts', { stationId: STATION, first: 1 });
		const target = newest.body.data.alerts[0].id;
		const response = await fetch(`${development.base}/graphql`, {
			method: 'POST',
			headers: { ...bearer(await development.token(CLINICIAN)), 'content-type': 'application/json' },
			body: JSON.stringify({
				query: `mutation { acknowledgeAlert(id: "${target}", acknowledgedBy: "someone-else") { id } }`,
			}),
		});
		const body = (await response.json()) as {
			data?: unknown;
			errors: { message: string; extensions: { code: string } }[];
		};
		// A validation error: the operation never ran, so nothing acknowledged anything.
		expect(body.errors[0]!.extensions.code).toBe('GRAPHQL_VALIDATION_FAILED');
		expect(body.errors[0]!.message).toContain('acknowledgedBy');
		expect(body.data).toBeUndefined();
		const { rows } = await development.pool.query(
			"SELECT count(*)::int AS n FROM monitoring_alerts WHERE acknowledged_by = 'someone-else'",
		);
		expect(rows[0].n).toBe(0);
	});
});

const alertCount = async () =>
	Number((await stack.pool.query('SELECT count(*)::int AS n FROM monitoring_alerts')).rows[0].n);

const severities = async (post: () => Promise<unknown>) => {
	const live = await connect(stack, doctor);
	const before = await alertCount();
	await post();
	const [event] = await live.until(1);
	live.close();
	return { severity: JSON.parse(event!.data).severity as string | undefined, raised: (await alertCount()) - before };
};

describe('classification over HTTP (F3, F4)', () => {
	it.each([
		['98.6 degF is a normal temperature', 'Body temperature', '98.6', '[degF]', 'normal', 0],
		['98.6 degC is critical', 'Body temperature', '98.6', 'Cel', 'critical', 1],
		['12 kPa systolic is normal', 'Systolic blood pressure', '12', 'kPa', 'normal', 0],
		['a unit with no conversion gets no severity', 'Body temperature', '310', 'K', undefined, 0],
		['a heart rate of 1e7 is critical', 'Heart rate', '10000000', '/min', 'critical', 1],
		['a heart rate of 1e21 is critical', 'Heart rate', '1e21', '/min', 'critical', 1],
		['a heart rate of exactly 40 is critical', 'Heart rate', '40', '/min', 'critical', 1],
		['a heart rate of exactly 130 is critical', 'Heart rate', '130', '/min', 'critical', 1],
		['text with no unit is no reading', 'Heart rate', '150', undefined, undefined, 0],
	] as const)('%s', async (_name, code, value, unit, severity, raised) => {
		const posted = unit === undefined ? { valueString: value } : { valueQuantity: { value: Number(value), unit } };
		const result = await severities(async () => {
			const response = await fetch(`${stack.base}/fhir/Observation`, {
				method: 'POST',
				headers: { ...bearer(await stack.token(CLINICIAN)), 'content-type': 'application/fhir+json' },
				body: JSON.stringify({ ...observationBody(patientId, code, 'text'), valueString: undefined, ...posted }),
			});
			expect(response.status).toBe(201);
		});
		expect(result).toEqual({ severity, raised });
	});

	it('rejects a non-finite quantity at the boundary instead of storing it', async () => {
		const raw = JSON.stringify(observationBody(patientId, 'Heart rate', '1')).replace('"value":1', '"value":1e999');
		for (const body of [raw, raw.replace('1e999', '-1e999')]) {
			const response = await fetch(`${stack.base}/fhir/Observation`, {
				method: 'POST',
				headers: { ...bearer(await stack.token(CLINICIAN)), 'content-type': 'application/fhir+json' },
				body,
			});
			expect(response.status).toBe(400);
		}
	});
});

const elsewhere = () => stack.token(CLINICIAN, { 'cognito:groups': ['station-icu-2'] });
const nowhere = () => stack.token(CLINICIAN, { 'cognito:groups': [] });

describe('Station membership (F1)', () => {
	let alertId: string;
	beforeAll(async () => {
		const live = await connect(stack, doctor);
		await observe(stack, patientId, 'Respiratory rate', '41');
		alertId = JSON.parse((await live.until(2))[1]!.data).alertId;
		live.close();
	});

	it('refuses the stream of a Station the token has no group for, and accepts the one it has', async () => {
		for (const token of [await elsewhere(), await nowhere()]) {
			const response = await fetch(`${stack.base}/stations/${STATION}/events`, { headers: bearer(token) });
			expect(response.status).toBe(403);
			expect(response.headers.get('content-type')).toContain('application/problem+json');
		}
		const member = await stack.token(CLINICIAN, { 'cognito:groups': ['doctor', 'station-icu-1'] });
		const response = await fetch(`${stack.base}/stations/${STATION}/events`, { headers: bearer(member) });
		expect(response.status).toBe(200);
		await response.body?.cancel();
	});

	it('refuses the Alerts query of a Station the token has no group for', async () => {
		for (const token of [await elsewhere(), await nowhere()]) {
			const list = await graphql(stack, token, 'alerts', { stationId: STATION });
			expect(list.body.errors[0].extensions.code).toBe('FORBIDDEN');
			expect(JSON.stringify(list.body)).not.toContain(alertId);
		}
	});

	it('answers NOT_FOUND, like an unknown id, when acknowledging an Alert of another Station, and changes nothing', async () => {
		const unknown = await graphql(stack, doctor, 'acknowledge-alert', { id: crypto.randomUUID() });
		for (const token of [await elsewhere(), await nowhere()]) {
			const response = await graphql(stack, token, 'acknowledge-alert', { id: alertId });
			expect(response.body.errors[0]).toEqual(unknown.body.errors[0]);
			expect(response.body.errors[0].extensions.code).toBe('NOT_FOUND');
		}
		const { rows } = await stack.pool.query('SELECT acknowledged_by FROM monitoring_alerts WHERE id = $1', [alertId]);
		expect(rows[0].acknowledged_by).toBeNull();
	});
});

describe('a token with only user/*.write (F2)', () => {
	it('can acknowledge an Alert of its Station but cannot read Alerts or anything else', async () => {
		const live = await connect(stack, doctor);
		await observe(stack, patientId, 'Respiratory rate', '42');
		const id = JSON.parse((await live.until(2))[1]!.data).alertId;
		live.close();
		const writer = await stack.token('openid user/*.write', { sub: crypto.randomUUID() });
		expect((await graphql(stack, writer, 'alerts', { stationId: STATION })).body.errors[0].extensions.code).toBe(
			'FORBIDDEN',
		);
		const ack = await graphql(stack, writer, 'acknowledge-alert', { id });
		expect(ack.status).toBe(200);
		expect(ack.body.data.acknowledgeAlert.id).toBe(id);
	});
});

describe('the database refuses what the protocol schemas refuse (F9)', () => {
	it.each([
		[
			'a ward event for station ICU',
			"INSERT INTO monitoring_ward_events (station_id, seq, event_type, payload) VALUES ('ICU', 1, 'observation', '{}')",
			/station_slug/,
		],
		[
			'a ward event for a station with a newline',
			"INSERT INTO monitoring_ward_events (station_id, seq, event_type, payload) VALUES (E'icu\\n', 1, 'observation', '{}')",
			/station_slug/,
		],
		[
			'a ward counter for station -icu',
			"INSERT INTO monitoring_ward_counters (station_id, last_seq) VALUES ('-icu', 1)",
			/station_slug/,
		],
	])('refuses %s', async (_name, statement, constraint) => {
		await expect(stack.pool.query(statement)).rejects.toThrow(constraint);
	});

	it.each([
		['a 201 character code', { code: 'c'.repeat(201), value: '1', unit: null }, /code_length/],
		['an empty code', { code: '', value: '1', unit: null }, /code_length/],
		['a 33 character value', { code: 'x', value: '9'.repeat(33), unit: null }, /value_length/],
		['a 51 character unit', { code: 'x', value: '1', unit: 'u'.repeat(51) }, /unit_length/],
		['an empty unit', { code: 'x', value: '1', unit: '' }, /unit_length/],
	])('refuses an Alert with %s', async (_name, row, constraint) => {
		const { rows } = await stack.pool.query('SELECT id FROM clinical_observations LIMIT 1');
		await expect(
			stack.pool.query(
				"INSERT INTO monitoring_alerts (station_id, observation_id, severity, code, value, unit) VALUES ('icu-1', $1, 'critical', $2, $3, $4)",
				[rows[0].id, row.code, row.value, row.unit],
			),
		).rejects.toThrow(constraint);
	});
});

describe('one transaction (checklist F)', () => {
	it('rolls back the Observation, its Ward event and its Alert when the outbox write fails', async () => {
		await stack.pool.query(`
			CREATE OR REPLACE FUNCTION refuse_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'outbox down'; END $$;
			CREATE TRIGGER refuse_outbox BEFORE INSERT ON outbox FOR EACH ROW EXECUTE FUNCTION refuse_outbox();
		`);
		try {
			const counts = async () =>
				(
					await stack.pool.query(
						`SELECT (SELECT count(*) FROM clinical_observations) AS o, (SELECT count(*) FROM monitoring_alerts) AS a, (SELECT count(*) FROM monitoring_ward_events) AS w`,
					)
				).rows[0];
			const before = await counts();
			const response = await observe(stack, patientId, 'Heart rate', '200');
			expect(response.status).toBe(500);
			expect(await counts()).toEqual(before);
		} finally {
			await stack.pool.query('DROP TRIGGER refuse_outbox ON outbox; DROP FUNCTION refuse_outbox()');
		}
	});

	it('keeps the sequence counter in step with the log after a rollback', async () => {
		const { rows } = await stack.pool.query(
			'SELECT c.last_seq, (SELECT max(seq) FROM monitoring_ward_events e WHERE e.station_id = c.station_id) AS m FROM monitoring_ward_counters c WHERE c.station_id = $1',
			[STATION],
		);
		expect(Number(rows[0].last_seq)).toBe(Number(rows[0].m));
	});
});
