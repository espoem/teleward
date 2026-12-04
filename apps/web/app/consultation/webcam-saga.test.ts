// @vitest-environment node
import { once } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
	CLOSE_CONSULTATION_ENDED,
	CLOSE_SESSION_EXPIRED,
	CLOSE_UPLOAD_REPLACED,
	UPLOAD_SUBPROTOCOL,
} from '@teleward/media-protocol';
import { WebSocketServer, type WebSocket as ServerSocket } from 'ws';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAppStore } from '~/store';
import { getPreviewStream } from './webcam-preview';
import {
	phaseOfCameraError,
	pickMimeType,
	RECORDER_MIME_TYPES,
	type RecorderLike,
	type WebcamDeps,
} from './webcam-saga';
import { startRequested, stopRequested } from './webcam-slice';

// The real store and saga against a real WebSocket server speaking the gateway's upload protocol. Only the browser's
// camera and recorder are fakes; Playwright covers the real ones.

const ENCOUNTER = '0b1f6a52-8f4c-4d4b-9a57-2c5d1f0e7a11';
const TOKEN = 'header.payload.signature';

class FakeTrack extends EventTarget {
	readyState: 'live' | 'ended' = 'live';
	stopped = 0;
	stop() {
		this.stopped += 1;
		this.readyState = 'ended';
	}
	/** The device vanished: the browser ends the track and says so. */
	unplug() {
		this.readyState = 'ended';
		this.dispatchEvent(new Event('ended'));
	}
}
class FakeStream {
	readonly track = new FakeTrack();
	getTracks() {
		return [this.track];
	}
	getVideoTracks() {
		return [this.track];
	}
}
class FakeRecorder extends EventTarget implements RecorderLike {
	state: 'inactive' | 'recording' | 'paused' = 'inactive';
	started = 0;
	start() {
		this.state = 'recording';
		this.started += 1;
	}
	stop() {
		this.state = 'inactive';
	}
	chunk(bytes: number[]) {
		const event = new Event('dataavailable');
		Object.assign(event, { data: new Blob([new Uint8Array(bytes)]) });
		this.dispatchEvent(event);
	}
}

let server: WebSocketServer;
let requests: IncomingMessage[];
let sockets: ServerSocket[];
let received: Buffer[];
let streams: FakeStream[];
let recorders: FakeRecorder[];
let token: string | undefined;
let mimeType: string | undefined;
let cameraError: unknown;
let app: ReturnType<typeof createAppStore>;
let cameraGate: Promise<void> | undefined;

const deps = (): WebcamDeps => ({
	gatewayUrl: () => `ws://127.0.0.1:${(server.address() as AddressInfo).port}`,
	accessToken: () => token,
	getUserMedia: async () => {
		await cameraGate;
		if (cameraError) throw cameraError;
		const stream = new FakeStream();
		streams.push(stream);
		return stream as unknown as MediaStream;
	},
	mimeType: () => mimeType,
	createRecorder: () => {
		const recorder = new FakeRecorder();
		recorders.push(recorder);
		return recorder;
	},
	createSocket: (url, protocols) => new WebSocket(url, protocols),
	backoff: { initialDelay: 10, maxDelay: 20 },
	maxAttempts: 3,
	healthyAfterMs: 100,
	trackCheckMs: 20,
});

const phase = () => app.store.getState().webcam;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate: () => boolean, what: string) {
	const deadline = Date.now() + 5000;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await sleep(5);
	}
}
const start = () => app.store.dispatch(startRequested({ encounterId: ENCOUNTER }));

beforeEach(async () => {
	requests = [];
	sockets = [];
	received = [];
	streams = [];
	recorders = [];
	token = TOKEN;
	mimeType = 'video/webm;codecs=vp8';
	cameraError = undefined;
	cameraGate = undefined;
	server = new WebSocketServer({
		host: '127.0.0.1',
		port: 0,
		handleProtocols: (protocols) => [...protocols][0] ?? false,
	});
	await once(server, 'listening');
	server.on('connection', (socket, request) => {
		requests.push(request);
		sockets.push(socket);
		socket.on('message', (data) => received.push(data as Buffer));
	});
	app = createAppStore(undefined, undefined, undefined, deps());
});

afterEach(async () => {
	app.stop();
	for (const client of server.clients) client.terminate();
	await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('choosing the recorder format', () => {
	it('prefers MP4 with H.264, then WebM with VP8, and names nothing else', () => {
		expect(RECORDER_MIME_TYPES).toEqual(['video/mp4;codecs=avc1', 'video/webm;codecs=vp8']);
		expect(pickMimeType(() => true)).toBe('video/mp4;codecs=avc1');
		expect(pickMimeType((type) => type.startsWith('video/webm'))).toBe('video/webm;codecs=vp8');
		expect(pickMimeType(() => false)).toBeUndefined();
	});

	it('reads a camera error: only NotAllowedError (and SecurityError) is a refusal', () => {
		expect(phaseOfCameraError(new DOMException('no', 'NotAllowedError'))).toBe('denied');
		expect(phaseOfCameraError(new DOMException('no', 'SecurityError'))).toBe('denied');
		expect(phaseOfCameraError(new DOMException('none', 'NotFoundError'))).toBe('no-camera');
		expect(phaseOfCameraError(new DOMException('busy', 'NotReadableError'))).toBe('no-camera');
		expect(phaseOfCameraError(new Error('other'))).toBe('no-camera');
	});
});

describe('the webcam saga', () => {
	it('shares: requests permission, uploads chunks over the upload path with the token as a subprotocol only', async () => {
		let release!: () => void;
		cameraGate = new Promise((resolve) => (release = resolve));
		start();
		expect(phase().phase).toBe('requesting');
		release();
		await until(() => phase().phase === 'sharing', 'sharing');
		const request = requests[0]!;
		expect(request.url).toBe(`/upload/${ENCOUNTER}`);
		expect(request.headers['sec-websocket-protocol']).toBe(`${UPLOAD_SUBPROTOCOL}, teleward.bearer.${TOKEN}`);
		expect(getPreviewStream()).toBe(streams[0]);
		await until(() => recorders.length === 1, 'the recorder');
		recorders[0]!.chunk([1, 2, 3]);
		recorders[0]!.chunk([]);
		recorders[0]!.chunk([4]);
		await until(() => received.length === 2, 'two chunks');
		expect(received.map((b) => [...b])).toEqual([[1, 2, 3], [4]]);
	});

	it.each([
		['NotAllowedError', 'denied'],
		['NotFoundError', 'no-camera'],
	])('shows %s as %s and opens no connection', async (name, expected) => {
		cameraError = new DOMException('x', name);
		start();
		await until(() => phase().phase === expected, expected);
		expect(requests).toHaveLength(0);
	});

	it('says unsupported when the browser records neither container, without asking for the camera', () => {
		mimeType = undefined;
		start();
		expect(phase().phase).toBe('unsupported');
		expect(streams).toHaveLength(0);
	});

	it('shows camera lost when the track ends, stops the recorder and the socket, and does not reconnect', async () => {
		start();
		await until(() => phase().phase === 'sharing', 'sharing');
		await until(() => recorders.length === 1, 'the recorder');
		streams[0]!.track.unplug();
		await until(() => phase().phase === 'camera-lost', 'camera lost');
		expect(recorders[0]!.state).toBe('inactive');
		await sleep(80);
		expect(requests).toHaveLength(1);
		expect(streams[0]!.track.stopped).toBeGreaterThan(0);
		expect(getPreviewStream()).toBeUndefined();
	});

	it('notices a stopped track that fired no ended event, by polling', async () => {
		start();
		await until(() => phase().phase === 'sharing', 'sharing');
		streams[0]!.track.readyState = 'ended';
		await until(() => phase().phase === 'camera-lost', 'camera lost');
		expect(phase().phase).toBe('camera-lost');
	});

	it('reconnects after an interrupted upload with a new recorder, then shares again', async () => {
		start();
		await until(() => phase().phase === 'sharing', 'sharing');
		await until(() => recorders.length === 1, 'the first recorder');
		sockets[0]!.terminate();
		await until(() => phase().phase === 'interrupted', 'interrupted');
		expect(phase().attempt).toBe(1);
		await until(() => sockets.length === 2 && phase().phase === 'sharing', 'sharing again');
		expect(recorders).toHaveLength(2);
		expect(recorders[0]!.state).toBe('inactive');
		expect(streams).toHaveLength(1);
	});

	it('gives up after the attempts run out and stops the camera', async () => {
		start();
		await until(() => phase().phase === 'sharing', 'sharing');
		server.on('connection', (socket) => socket.terminate());
		sockets[0]!.terminate();
		await until(() => phase().phase === 'stopped', 'stopped');
		expect(phase().reason).toBe('failed');
		expect(streams[0]!.track.stopped).toBeGreaterThan(0);
	});

	it.each([
		[CLOSE_CONSULTATION_ENDED, 'ended'],
		[CLOSE_SESSION_EXPIRED, 'expired'],
		[CLOSE_UPLOAD_REPLACED, 'replaced'],
	])('stops for good on close code %i (%s) with no reconnect and every track stopped', async (code, reason) => {
		start();
		await until(() => phase().phase === 'sharing', 'sharing');
		sockets[0]!.close(code, 'bye');
		await until(() => phase().phase === 'stopped', 'stopped');
		expect(phase().reason).toBe(reason);
		await sleep(80);
		expect(requests).toHaveLength(1);
		expect(streams[0]!.track.stopped).toBeGreaterThan(0);
	});

	it('stops when asked: the socket closes, the camera is off, nothing reconnects', async () => {
		start();
		await until(() => phase().phase === 'sharing', 'sharing');
		app.store.dispatch(stopRequested());
		await until(() => phase().phase === 'stopped', 'stopped');
		expect(phase().reason).toBe('user');
		expect(streams[0]!.track.stopped).toBeGreaterThan(0);
		await until(() => sockets[0]!.readyState === 3, 'the socket closed');
		await sleep(60);
		expect(requests).toHaveLength(1);
	});

	it('stops a camera that arrives after the sharing was cancelled', async () => {
		let release!: () => void;
		cameraGate = new Promise((resolve) => (release = resolve));
		start();
		app.store.dispatch(stopRequested());
		release();
		await until(() => streams.length === 1, 'the late camera');
		await until(() => streams[0]!.track.stopped > 0, 'the late camera stopped');
		expect(requests).toHaveLength(0);
	});

	it('stops when the sign-in is gone', async () => {
		token = undefined;
		start();
		await until(() => phase().phase === 'stopped', 'stopped');
		expect(phase().reason).toBe('expired');
		expect(streams[0]!.track.stopped).toBeGreaterThan(0);
	});

	it('refuses an encounter id that is not a UUID', () => {
		app.store.dispatch(startRequested({ encounterId: '../admin' }));
		expect(phase().phase).toBe('stopped');
		expect(streams).toHaveLength(0);
	});
});
