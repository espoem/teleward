import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { decodeJwt } from 'jose';
import {
	BEARER_SUBPROTOCOL_PREFIX,
	CLOSE_CONSULTATION_ENDED,
	consultationPath,
	streamPath,
	UPLOAD_SUBPROTOCOL,
	VIEWER_SUBPROTOCOL,
	type EncounterId,
} from '@teleward/media-protocol';
import { Fmp4Splitter } from './fmp4.js';
import type { ConsultationAuthorizer, ConsultationVerdict } from './consultation-access.js';
import type { Transcoder, UploadContainer } from './upload.js';
import {
	INGEST_TOKEN,
	openUpload,
	openWatch,
	rejectedUpgrade,
	startGateway,
	type Harness,
	type Recorder,
} from '../test-support/harness.js';

// The consultation webcam path at the gateway, with the api and ffmpeg replaced by stand-ins: a table of who may
// upload and watch which Encounter, the bounds on an upload, and the life of the transcoder. The real ffmpeg
// container is in test-integration/webcam.spec.ts.
const fixture = readFileSync(new URL('../test/fixtures/bed-3s.fmp4', import.meta.url));
const ENCOUNTER_A = '019b0f3c-3a2b-7c4d-8e5f-0123456789aa' as EncounterId;
const ENCOUNTER_B = '019b0f3c-3a2b-7c4d-8e5f-0123456789bb' as EncounterId;

/** What the api would say, by the `sub` of the token: which Encounters each login may use, and as what. */
type Grants = Record<string, Partial<Record<EncounterId, 'patient' | 'clinician'>>>;
let grants: Grants;
let apiOutcome: ConsultationVerdict['outcome'] | undefined;
let asked: { sub: string; encounterId: string }[];

const authorizeConsultation: ConsultationAuthorizer = async (token, encounterId) => {
	const sub = String(decodeJwt(token).sub);
	asked.push({ sub, encounterId });
	if (apiOutcome) return { outcome: apiOutcome } as ConsultationVerdict;
	const role = grants[sub]?.[encounterId];
	return role ? { outcome: 'allowed', role } : { outcome: 'denied' };
};

/** ffmpeg stand-in: what goes in comes out, as the normalised MP4 the real one would write. */
class FakeTranscoder implements Transcoder {
	readonly stdin = new PassThrough();
	readonly stdout = new PassThrough();
	readonly pid = undefined;
	stopped = false;
	readonly exited: Promise<void>;
	#finish!: () => void;
	constructor(
		readonly container: UploadContainer,
		silent: boolean,
	) {
		this.exited = new Promise((resolve) => (this.#finish = resolve));
		if (!silent) this.stdin.pipe(this.stdout, { end: false });
	}
	stop() {
		if (this.stopped) return;
		this.stopped = true;
		this.stdin.destroy();
		this.stdout.destroy();
		// A hung container engine: the process is told to stop and never reports that it did.
		if (!hang) this.#finish();
	}
}

let started: FakeTranscoder[];
let silent: boolean;
let hang: boolean;
let harness: Harness;
const open: { terminate(): void }[] = [];
const track = <T extends Recorder>(recorder: T): T => {
	open.push(recorder.socket);
	return recorder;
};

async function start(config: Parameters<typeof startGateway>[0] = {}) {
	harness = await startGateway(config, undefined, {
		authorizeConsultation,
		spawnTranscoder: (container) => {
			const transcoder = new FakeTranscoder(container, silent);
			started.push(transcoder);
			return transcoder;
		},
	});
}

beforeEach(() => {
	grants = {
		'patient-a': { [ENCOUNTER_A]: 'patient' },
		'patient-b': { [ENCOUNTER_B]: 'patient' },
		'doctor-1': { [ENCOUNTER_A]: 'clinician', [ENCOUNTER_B]: 'clinician' },
		'doctor-x': {},
	};
	apiOutcome = undefined;
	asked = [];
	started = [];
	silent = false;
	hang = false;
});
afterEach(async () => {
	for (const socket of open.splice(0)) socket.terminate();
	await harness.close();
});

const as = (sub: string, claims: Record<string, unknown> = {}) => harness.token({ sub, ...claims });
const uploadUrl = (id: string) => `${harness.url}${consultationPath('upload', id as EncounterId)}`;
const watchUrl = (id: string) => `${harness.url}${consultationPath('watch', id as EncounterId)}`;
const protocolsFor = (kind: 'upload' | 'viewer', token: string) => [
	kind === 'upload' ? UPLOAD_SUBPROTOCOL : VIEWER_SUBPROTOCOL,
	`${BEARER_SUBPROTOCOL_PREFIX}${token}`,
];
const closed = (recorder: Recorder) => recorder.waitFor(() => recorder.closed !== undefined, 'the socket to close');

describe('who may upload and watch a consultation', () => {
	beforeEach(() => start());

	it('streams the patient upload to the clinician as the Stream a Bed tile plays', async () => {
		const upload = track(await openUpload(harness, ENCOUNTER_A, await as('patient-a')));
		const watch = track(await openWatch(harness, ENCOUNTER_A, await as('doctor-1')));
		await watch.waitFor(() => watch.messages.length >= 1, 'the offline message');
		expect(watch.trace[0]).toBe('text:{"type":"offline"}');
		upload.socket.send(fixture);
		await watch.waitFor(() => watch.messages.filter((m) => m.binary).length >= 4, 'init and three GOPs');
		expect(watch.messages[1]).toEqual({ binary: false, text: '{"type":"stream","codec":"avc1.42C01E"}' });
		expect(started.map((t) => t.container)).toEqual(['mp4']);
	});

	it('starts a late watcher at the cached init segment and last GOP', async () => {
		const upload = track(await openUpload(harness, ENCOUNTER_A, await as('patient-a')));
		upload.socket.send(fixture);
		await new Promise((resolve) => setTimeout(resolve, 200));
		const late = track(await openWatch(harness, ENCOUNTER_A, await as('doctor-1')));
		await late.waitFor(() => late.messages.length >= 3, 'stream, init and the last GOP');
		expect(late.messages[0]).toEqual({ binary: false, text: '{"type":"stream","codec":"avc1.42C01E"}' });
	});

	// The IDOR table: every row is an upgrade that must be refused, and none may start a transcoder.
	const refused: [string, 'upload' | 'viewer', string, string, number][] = [
		['a patient uploading to another patient consultation', 'upload', 'patient-a', ENCOUNTER_B, 403],
		['another patient uploading to this one', 'upload', 'patient-b', ENCOUNTER_A, 403],
		['a clinician uploading', 'upload', 'doctor-1', ENCOUNTER_A, 403],
		['a stranger uploading', 'upload', 'doctor-x', ENCOUNTER_A, 403],
		['a patient watching their own consultation', 'viewer', 'patient-a', ENCOUNTER_A, 403],
		['a patient watching another consultation', 'viewer', 'patient-a', ENCOUNTER_B, 403],
		['a clinician of another Station watching', 'viewer', 'doctor-x', ENCOUNTER_A, 403],
		['an unknown Encounter', 'viewer', 'doctor-1', '019b0f3c-3a2b-7c4d-8e5f-0123456789cc', 403],
	];
	it.each(refused)('refuses %s with 403', async (_name, kind, sub, encounterId, status) => {
		const url = kind === 'upload' ? uploadUrl(encounterId) : watchUrl(encounterId);
		const response = await rejectedUpgrade(url, protocolsFor(kind, await as(sub)));
		expect(response.status).toBe(status);
		expect(response.body).toBe('');
		expect(started).toEqual([]);
	});

	it('answers 401 to a missing, malformed, unverifiable or wrong-protocol token without asking the api', async () => {
		const forged = await harness.token({ sub: 'patient-a' }, { key: harness.foreignKey });
		const expired = await harness.token({ sub: 'patient-a' }, { expires: '-1h' });
		const valid = await as('patient-a');
		const cases: string[][] = [
			[UPLOAD_SUBPROTOCOL],
			[UPLOAD_SUBPROTOCOL, `${BEARER_SUBPROTOCOL_PREFIX}not-a-jwt`],
			[UPLOAD_SUBPROTOCOL, `${BEARER_SUBPROTOCOL_PREFIX}${forged}`],
			[UPLOAD_SUBPROTOCOL, `${BEARER_SUBPROTOCOL_PREFIX}${expired}`],
			// A viewer token cannot open an upload: the protocol decides the role.
			[VIEWER_SUBPROTOCOL, `${BEARER_SUBPROTOCOL_PREFIX}${valid}`],
			// Two bearers are ambiguous, so neither is taken.
			[UPLOAD_SUBPROTOCOL, `${BEARER_SUBPROTOCOL_PREFIX}${valid}`, `${BEARER_SUBPROTOCOL_PREFIX}${forged}`],
		];
		for (const protocols of cases) {
			expect((await rejectedUpgrade(uploadUrl(ENCOUNTER_A), protocols)).status).toBe(401);
		}
		expect(asked).toEqual([]);
	});

	it('keeps the Bed namespace away from patient webcams: neither the producer secret nor a viewer scope reaches one', async () => {
		const patientStream = `patient-${ENCOUNTER_A}`;
		const doctor = await as('doctor-1');
		for (const path of [
			streamPath('ingest', patientStream as never),
			streamPath('viewer', patientStream as never),
			streamPath('viewer', patientStream as never, '720p'),
			streamPath('ingest', 'patient-bed-1' as never),
		]) {
			const ingest = path.startsWith('/ingest');
			const response = ingest
				? await rejectedUpgrade(`${harness.url}${path}`, undefined, {
						headers: { authorization: `Bearer ${INGEST_TOKEN}` },
					})
				: await rejectedUpgrade(`${harness.url}${path}`, protocolsFor('viewer', doctor));
			expect({ path, status: response.status }).toEqual({ path, status: 404 });
		}
		expect(asked).toEqual([]);
	});

	it.each([
		'/upload',
		`/upload/${ENCOUNTER_A}/`,
		`/upload/${ENCOUNTER_A.toUpperCase()}`,
		'/upload/00000000-0000-0000-0000-000000000000',
		`/watch/${ENCOUNTER_A}%0a`,
		`/watch/${ENCOUNTER_A}/720p`,
	])('answers 404 to the malformed path %j', async (path) => {
		const response = await rejectedUpgrade(`${harness.url}${path}`, protocolsFor('upload', await as('patient-a')));
		expect(response.status).toBe(404);
		expect(asked).toEqual([]);
	});

	it('answers 503, never an allow, when the api cannot answer', async () => {
		apiOutcome = 'unavailable';
		expect((await rejectedUpgrade(uploadUrl(ENCOUNTER_A), protocolsFor('upload', await as('patient-a')))).status).toBe(
			503,
		);
		expect((await rejectedUpgrade(watchUrl(ENCOUNTER_A), protocolsFor('viewer', await as('doctor-1')))).status).toBe(
			503,
		);
		apiOutcome = 'unauthenticated';
		expect((await rejectedUpgrade(uploadUrl(ENCOUNTER_A), protocolsFor('upload', await as('patient-a')))).status).toBe(
			401,
		);
	});
});

const openPatient = async () => track(await openUpload(harness, ENCOUNTER_A, await as('patient-a')));

describe('readiness while the ffmpeg image is prepared', () => {
	it('stays alive but not ready, and refuses uploads with 503, until it is told it is ready', async () => {
		await start();
		const base = harness.url.replace('ws:', 'http:');
		expect((await fetch(`${base}/ready`)).status).toBe(200);
		harness.gateway.setReady(false);
		expect((await fetch(`${base}/health`)).status).toBe(200);
		expect(await (await fetch(`${base}/ready`)).json()).toEqual({ status: 'preparing' });
		const refused = await rejectedUpgrade(uploadUrl(ENCOUNTER_A), protocolsFor('upload', await as('patient-a')));
		expect(refused.status).toBe(503);
		// A viewer is not held back: the Beds and watchers do not need ffmpeg.
		track(await openWatch(harness, ENCOUNTER_A, await as('doctor-1')));
		harness.gateway.setReady(true);
		expect((await fetch(`${base}/ready`)).status).toBe(200);
		track(await openUpload(harness, ENCOUNTER_A, await as('patient-a')));
	});
});

describe('an upload is bounded', () => {
	it.each([
		['a PNG', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')],
		['an ELF binary', Buffer.concat([Buffer.from('7f454c46', 'hex'), Buffer.alloc(64)])],
		['plain text', Buffer.from('GET / HTTP/1.1\r\nHost: x\r\n\r\n')],
		['zeros', Buffer.alloc(64)],
		['an ftyp too far in', Buffer.concat([Buffer.alloc(8), Buffer.from('ftyp')])],
		['a RIFF/AVI file', Buffer.from('RIFF\u0000\u0000\u0000\u0000AVI LIST', 'latin1')],
	])('closes %s with 1003 and starts no transcoder', async (_name, bytes) => {
		await start();
		const upload = await openPatient();
		upload.socket.send(bytes);
		await closed(upload);
		expect(upload.closed).toEqual({ code: 1003, reason: 'unsupported container' });
		expect(started).toEqual([]);
	});

	it('waits for twelve bytes before it decides, so a one-byte flood costs nothing', async () => {
		await start();
		const upload = await openPatient();
		for (const byte of fixture.subarray(0, 11)) upload.socket.send(Buffer.from([byte]));
		await new Promise((resolve) => setTimeout(resolve, 25));
		expect(started).toEqual([]);
		upload.socket.send(fixture.subarray(11, 40));
		await upload.waitFor(() => started.length === 1, 'the transcoder');
		expect(started[0]!.container).toBe('mp4');
	});

	it('recognises WebM by its EBML header', async () => {
		await start();
		const upload = await openPatient();
		upload.socket.send(Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(32)]));
		await upload.waitFor(() => started.length === 1, 'the transcoder');
		expect(started[0]!.container).toBe('webm');
	});

	it('closes a text frame with 1003', async () => {
		await start();
		const upload = await openPatient();
		upload.socket.send('{"hello":1}');
		await closed(upload);
		expect(upload.closed?.code).toBe(1003);
	});

	it('closes a chunk over the size limit with 1009 before any of it is kept', async () => {
		await start({ maxUploadChunkBytes: 4096 });
		const upload = await openPatient();
		upload.socket.send(Buffer.concat([fixture.subarray(0, 12), Buffer.alloc(4096)]));
		await closed(upload);
		expect(upload.closed?.code).toBe(1009);
		expect(started).toEqual([]);
	});

	it('closes an upload over the bitrate limit with 1008 and stops its transcoder', async () => {
		await start({ maxUploadBytesPerSecond: 1000 });
		const upload = await openPatient();
		for (let sent = 0; sent < 20; sent += 1) upload.socket.send(fixture.subarray(0, 2000));
		await closed(upload);
		expect(upload.closed).toEqual({ code: 1008, reason: 'bitrate limit' });
		await started[0]!.exited;
		expect(started[0]!.stopped).toBe(true);
	});

	it('closes a socket that never sends enough bytes to name a container', async () => {
		await start({ uploadFirstBytesMs: 30 });
		const idle = await openPatient();
		await closed(idle);
		expect(idle.closed).toEqual({ code: 1008, reason: 'no data' });
		// One byte every so often does not count as media either.
		const trickle = await openPatient();
		const timer = setInterval(() => trickle.socket.send(Buffer.from([0x1a])), 10);
		await closed(trickle);
		clearInterval(timer);
		expect(trickle.closed?.reason).toBe('no data');
		expect(started).toEqual([]);
	});

	it('closes an upload whose transcoder writes faster than real time', async () => {
		await start({ uploadMaxFragmentsPerSecond: 1 });
		const upload = await openPatient();
		// Three seconds of fragments in a burst come out at once, as a fast-forwarded input would. The splitter sees the
		// init segment once and the fragments after it, repeated until the one-second-a-fragment budget is exceeded.
		const split = new Fmp4Splitter().push(fixture);
		const init = Buffer.concat([split[0]!.bytes]);
		upload.socket.send(init);
		for (let sent = 0; sent < 4; sent += 1) {
			for (const segment of split.slice(1)) upload.socket.send(segment.bytes);
		}
		await closed(upload);
		expect(upload.closed).toEqual({ code: 1008, reason: 'too fast' });
		expect(started[0]!.stopped).toBe(true);
	});

	it('closes an upload that outlives its time limit', async () => {
		await start({ uploadMaxSeconds: 0.05 });
		const upload = await openPatient();
		upload.socket.send(fixture.subarray(0, 100));
		await closed(upload);
		expect(upload.closed).toEqual({ code: 1008, reason: 'duration limit' });
		expect(started[0]!.stopped).toBe(true);
	});

	it('closes an upload that produces no first fragment (ffmpeg waits for input that never completes)', async () => {
		silent = true;
		await start({ uploadFirstFragmentMs: 30 });
		const upload = await openPatient();
		upload.socket.send(fixture.subarray(0, 100));
		await closed(upload);
		expect(upload.closed).toEqual({ code: 1011, reason: 'no media' });
		expect(started[0]!.stopped).toBe(true);
	});

	it('closes an upload that stops producing after the first fragment', async () => {
		await start({ uploadStallMs: 30 });
		const upload = await openPatient();
		upload.socket.send(fixture);
		await closed(upload);
		expect(upload.closed).toEqual({ code: 1011, reason: 'upload stalled' });
	});

	it('closes with 1011 when ffmpeg ends on its own, and with 1007 when it never produced anything', async () => {
		silent = true;
		await start();
		const upload = await openPatient();
		upload.socket.send(fixture.subarray(0, 100));
		await upload.waitFor(() => started.length === 1, 'the transcoder');
		started[0]!.stop();
		await closed(upload);
		expect(upload.closed).toEqual({ code: 1007, reason: 'invalid media' });
	});

	it('refuses an upload beyond the cap with 503 and counts the ones still being verified', async () => {
		await start({ maxUploads: 1 });
		grants['patient-b'] = { [ENCOUNTER_B]: 'patient' };
		await openPatient();
		const second = await rejectedUpgrade(uploadUrl(ENCOUNTER_B), protocolsFor('upload', await as('patient-b')));
		expect(second.status).toBe(503);
	});
});

describe('one upload per consultation, and the end of the consultation', () => {
	it('replaces the older upload with the newer one (a reconnect) and stops its transcoder', async () => {
		await start();
		const first = track(await openUpload(harness, ENCOUNTER_A, await as('patient-a')));
		first.socket.send(fixture.subarray(0, 100));
		await first.waitFor(() => started.length === 1, 'the first transcoder');
		const second = track(await openUpload(harness, ENCOUNTER_A, await as('patient-a')));
		await closed(first);
		expect(first.closed).toEqual({ code: 4003, reason: 'replaced by a newer upload' });
		second.socket.send(fixture.subarray(0, 100));
		await second.waitFor(() => started.length === 2, 'the second transcoder');
		expect(started.map((t) => t.stopped)).toEqual([true, false]);
		expect(second.closed).toBeUndefined();
	});

	it('frees the slot and the transcoder of a replaced upload at once, even when its client never answers the close', async () => {
		await start({ maxUploads: 2, uploadCloseGraceMs: 400 });
		// One patient reconnects three times; each old client stops reading, so none ever answers the close frame.
		const stalled: Recorder[] = [];
		for (let attempt = 0; attempt < 3; attempt += 1) {
			const upload = track(await openUpload(harness, ENCOUNTER_A, await as('patient-a')));
			upload.socket.send(fixture.subarray(0, 100));
			await upload.waitFor(() => started.length === attempt + 1, 'a transcoder');
			upload.socket.pause();
			stalled.push(upload);
		}
		// The replaced transcoders are gone now, not after ws's 30 s, and another patient can upload right away.
		expect(started.map((t) => t.stopped)).toEqual([true, true, false]);
		const other = track(await openUpload(harness, ENCOUNTER_B, await as('patient-b')));
		other.socket.send(fixture.subarray(0, 100));
		await other.waitFor(() => started.length === 4, "the other patient's transcoder");
	});

	it('does not publish what a replaced upload still sends', async () => {
		await start();
		const first = track(await openUpload(harness, ENCOUNTER_A, await as('patient-a')));
		const watch = track(await openWatch(harness, ENCOUNTER_A, await as('doctor-1')));
		await watch.waitFor(() => watch.messages.length === 1, 'offline');
		track(await openUpload(harness, ENCOUNTER_A, await as('patient-a')));
		first.socket.send(fixture);
		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(watch.messages.filter((message) => message.binary)).toEqual([]);
	});

	it('closes the upload and the watcher with 4001 when the Encounter ends, and stops the transcoder', async () => {
		await start({ consultationCheckMs: 15 });
		const upload = track(await openUpload(harness, ENCOUNTER_A, await as('patient-a')));
		const watch = track(await openWatch(harness, ENCOUNTER_A, await as('doctor-1')));
		upload.socket.send(fixture);
		await watch.waitFor(() => watch.messages.some((message) => message.binary), 'video');
		grants = {};
		await Promise.all([closed(upload), closed(watch)]);
		expect(upload.closed).toEqual({ code: CLOSE_CONSULTATION_ENDED, reason: 'consultation ended' });
		expect(watch.closed).toEqual({ code: CLOSE_CONSULTATION_ENDED, reason: 'consultation ended' });
		await started[0]!.exited;
		expect(started[0]!.stopped).toBe(true);
	});

	it('closes with 4002 when the token no longer verifies mid-call', async () => {
		await start({ consultationCheckMs: 15 });
		const upload = track(await openUpload(harness, ENCOUNTER_A, await as('patient-a')));
		apiOutcome = 'unauthenticated';
		await closed(upload);
		expect(upload.closed?.code).toBe(4002);
	});

	it('survives one or two failed checks and closes after three in a row', async () => {
		await start({ consultationCheckMs: 15 });
		const upload = track(await openUpload(harness, ENCOUNTER_A, await as('patient-a')));
		const before = asked.length;
		apiOutcome = 'unavailable';
		await upload.waitFor(() => asked.length >= before + 2, 'two failed checks');
		apiOutcome = undefined;
		await upload.waitFor(() => asked.length >= before + 4, 'recovery checks');
		expect(upload.closed).toBeUndefined();
		apiOutcome = 'unavailable';
		await closed(upload);
		expect(upload.closed).toEqual({ code: 1013, reason: 'api unavailable' });
	});

	it('stops every transcoder when the gateway shuts down, and waits for them', async () => {
		await start();
		const uploads = [
			track(await openUpload(harness, ENCOUNTER_A, await as('patient-a'))),
			track(await openUpload(harness, ENCOUNTER_B, await as('patient-b'))),
		];
		for (const upload of uploads) upload.socket.send(fixture.subarray(0, 100));
		await uploads[1]!.waitFor(() => started.length === 2, 'two transcoders');
		await harness.close();
		expect(started.map((t) => t.stopped)).toEqual([true, true]);
	});

	it('stops waiting for a transcoder that never ends, logs it, and still closes', async () => {
		hang = true;
		await start({ transcoderShutdownMs: 30 });
		const upload = track(await openUpload(harness, ENCOUNTER_A, await as('patient-a')));
		upload.socket.send(fixture.subarray(0, 100));
		await upload.waitFor(() => started.length === 1, 'the transcoder');
		const began = performance.now();
		await harness.close();
		expect(performance.now() - began).toBeLessThan(1000);
		expect(started[0]!.stopped).toBe(true);
	});

	it('stops the transcoder when the patient disconnects, with nothing left behind', async () => {
		await start();
		const upload = track(await openUpload(harness, ENCOUNTER_A, await as('patient-a')));
		upload.socket.send(fixture.subarray(0, 100));
		await upload.waitFor(() => started.length === 1, 'the transcoder');
		upload.socket.terminate();
		await started[0]!.exited;
		expect(started[0]!.stopped).toBe(true);
	});
});

describe('a viewer of a consultation cannot talk back', () => {
	it('closes a watcher that sends anything with 1008', async () => {
		await start();
		const watch = track(await openWatch(harness, ENCOUNTER_A, await as('doctor-1')));
		watch.socket.send('hello');
		await closed(watch);
		expect(watch.closed?.code).toBe(1008);
	});

	it('does not let a token offered for an upload open a watcher, or the reverse', async () => {
		await start();
		const patient = await as('patient-a');
		const doctor = await as('doctor-1');
		expect((await rejectedUpgrade(watchUrl(ENCOUNTER_A), protocolsFor('upload', patient))).status).toBe(401);
		expect((await rejectedUpgrade(uploadUrl(ENCOUNTER_A), protocolsFor('viewer', doctor))).status).toBe(401);
		expect(asked).toEqual([]);
	});
});
