// @vitest-environment node
import { once } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { propagation, trace } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { encodeViewerMessage, type AvcCodec } from '@teleward/media-protocol';
import { Traceparent } from '@teleward/monitoring-protocol';
import { WebSocketServer, type WebSocket as ServerSocket } from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStore } from '~/store';
import type { Player, PlayerEvent } from './mse-player';
import type { StreamDeps } from './stream-saga';
import { selectStream, watchRequested, watchStopped } from './stream-slice';
import { registerVideo } from './video-registry';

// The real store and the real saga against a real WebSocket server speaking the gateway's protocol. Only the
// MSE player is replaced: jsdom and Node have no MediaSource, and Playwright covers the real one.

const CODEC: AvcCodec = 'avc1.42C01E';
const TOKEN = 'header.payload.signature';

class FakePlayer implements Player {
	readonly resets: AvcCodec[] = [];
	readonly appended: number[] = [];
	destroyed = false;
	#listeners = new Set<(event: PlayerEvent) => void>();
	reset(codec: AvcCodec) {
		this.resets.push(codec);
	}
	append(bytes: Uint8Array) {
		if (appendFails) throw new DOMException('The SourceBuffer has been removed.', 'InvalidStateError');
		this.appended.push(bytes.length);
	}
	subscribe(listener: (event: PlayerEvent) => void) {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}
	destroy() {
		this.destroyed = true;
	}
	fire(event: PlayerEvent) {
		for (const listener of this.#listeners) listener(event);
	}
}

let server: WebSocketServer;
let requests: IncomingMessage[];
let sockets: ServerSocket[];
let players: FakePlayer[];
let token: string | undefined;
let appendFails = false;
let app: ReturnType<typeof createAppStore>;

const deps = (): StreamDeps => ({
	gatewayUrl: () => `ws://127.0.0.1:${(server.address() as AddressInfo).port}`,
	accessToken: () => token,
	createPlayer: () => {
		const player = new FakePlayer();
		players.push(player);
		return player;
	},
	backoff: { initialDelay: 5, maxDelay: 10 },
	healthyAfterMs: 25,
});

const HEALTHY_MS = 40;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const status = () => selectStream(app.store.getState(), 'bed-1');

async function until(predicate: () => boolean, what: string) {
	const deadline = Date.now() + 5000;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

beforeEach(async () => {
	requests = [];
	sockets = [];
	players = [];
	token = TOKEN;
	appendFails = false;
	server = new WebSocketServer({
		host: '127.0.0.1',
		port: 0,
		handleProtocols: (protocols) => [...protocols][0] ?? false,
	});
	await once(server, 'listening');
	server.on('connection', (socket, request) => {
		requests.push(request);
		sockets.push(socket);
	});
	app = createAppStore(deps());
	registerVideo('bed-1', {} as HTMLVideoElement);
});

afterEach(async () => {
	app.stop();
	for (const client of server.clients) client.terminate();
	await new Promise<void>((resolve) => server.close(() => resolve()));
});

const watch = async () => {
	app.store.dispatch(watchRequested({ streamId: 'bed-1' }));
	await until(() => sockets.length >= 1, 'the first connection');
};

describe('the stream saga', () => {
	it('connects to the viewer path with the token as a subprotocol, never in the URL', async () => {
		await watch();
		expect(requests[0]!.url).toBe('/streams/bed-1');
		expect(requests[0]!.headers['sec-websocket-protocol']).toBe(`teleward.media.v1, teleward.bearer.${TOKEN}`);
		expect(JSON.stringify(requests[0]!.headers)).not.toContain('authorization');
		expect(status()).toEqual({ status: 'buffering', attempt: 0 });
	});

	it('offers the trace of the connection as a traceparent subprotocol, and ends its span when the socket closes', async () => {
		const exporter = new InMemorySpanExporter();
		trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }));
		propagation.setGlobalPropagator(new W3CTraceContextPropagator());
		try {
			await watch();
			const offered = String(requests[0]!.headers['sec-websocket-protocol']).split(', ');
			expect(offered).toHaveLength(3);
			const traceparent = offered[2]!.slice('teleward.traceparent.'.length);
			expect(offered[2]).toMatch(/^teleward\.traceparent\./);
			expect(Traceparent.safeParse(traceparent).success).toBe(true);

			sockets[0]!.close();
			await until(() => exporter.getFinishedSpans().length === 1, 'the connection span to end');
			const [span] = exporter.getFinishedSpans();
			expect(span!.name).toBe('stream.viewer');
			expect(traceparent).toBe(`00-${span!.spanContext().traceId}-${span!.spanContext().spanId}-01`);
		} finally {
			trace.disable();
			propagation.disable();
		}
	});

	it('resets the player on a stream message, appends media in order, and goes live when the player plays', async () => {
		await watch();
		sockets[0]!.send(encodeViewerMessage({ type: 'stream', codec: CODEC }));
		sockets[0]!.send(Buffer.alloc(40));
		sockets[0]!.send(Buffer.alloc(100));
		await until(() => players[0]!.appended.length === 2, 'both media messages');
		expect(players[0]!.resets).toEqual([CODEC]);
		expect(players[0]!.appended).toEqual([40, 100]);
		expect(status().status).toBe('buffering');

		players[0]!.fire('playing');
		await until(() => status().status === 'live', 'live');
		players[0]!.fire('waiting');
		await until(() => status().status === 'buffering', 'buffering after a stall');
		players[0]!.fire('playing');
		await until(() => status().status === 'live', 'live again');
	});

	it('shows offline while the gateway has no producer and recovers when one returns', async () => {
		await watch();
		sockets[0]!.send(encodeViewerMessage({ type: 'offline' }));
		await until(() => status().status === 'offline', 'offline');
		sockets[0]!.send(encodeViewerMessage({ type: 'stream', codec: CODEC }));
		await until(() => status().status === 'buffering', 'buffering');
		players[0]!.fire('playing');
		await until(() => status().status === 'live', 'live');
		expect(sockets).toHaveLength(1);
	});

	it('shows offline when the browser cannot decode the codec', async () => {
		await watch();
		players[0]!.fire('unsupported');
		await until(() => status().status === 'offline', 'offline');
		expect(sockets).toHaveLength(1);
	});

	it('ignores text that is not a valid control message', async () => {
		await watch();
		for (const text of ['', 'null', '{"type":"stream"}', '{"type":"stream","codec":"avc1.42c01e"}', 'not json']) {
			sockets[0]!.send(text);
		}
		sockets[0]!.send(encodeViewerMessage({ type: 'offline' }));
		await until(() => status().status === 'offline', 'the valid message after the invalid ones');
		expect(players[0]!.resets).toEqual([]);
	});

	it('reconnects with a fresh player after the connection drops, and counts attempts only until it plays again', async () => {
		await watch();
		sockets[0]!.send(encodeViewerMessage({ type: 'stream', codec: CODEC }));
		await until(() => players[0]!.resets.length === 1, 'the first stream');
		players[0]!.fire('playing');
		await until(() => status().status === 'live', 'live');
		await sleep(HEALTHY_MS);

		sockets[0]!.terminate();
		await until(() => status().status === 'reconnecting', 'reconnecting');
		await until(() => sockets.length === 2, 'the second connection');
		expect(players[0]!.destroyed).toBe(true);
		expect(players).toHaveLength(2);
		// It played before it dropped, so this is the first failure of a healthy Stream.
		expect(status().attempt).toBe(1);

		sockets[1]!.send(encodeViewerMessage({ type: 'stream', codec: CODEC }));
		await until(() => players[1]!.resets.length === 1, 'the new stream');
		players[1]!.fire('playing');
		await until(() => status().status === 'live' && status().attempt === 1, 'live again');
		await sleep(HEALTHY_MS);

		sockets[1]!.terminate();
		await until(() => sockets.length === 3, 'the third connection');
		expect(status().attempt).toBe(1);
	});

	it('keeps retrying with growing attempts while the gateway refuses connections', async () => {
		await watch();
		sockets[0]!.terminate();
		await until(() => sockets.length === 2, 'a retry');
		sockets[1]!.terminate();
		await until(() => status().attempt >= 2, 'a second failed attempt');
		expect(status().status).toBe('reconnecting');
	});

	it('stops for good when the watch stops: closes the socket, destroys the player and does not retry', async () => {
		await watch();
		app.store.dispatch(watchStopped({ streamId: 'bed-1' }));
		await until(() => players[0]!.destroyed, 'the player to be destroyed');
		await until(() => sockets[0]!.readyState === sockets[0]!.CLOSED, 'the socket to close');
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(sockets).toHaveLength(1);
		expect(app.store.getState().streams['bed-1']).toBeUndefined();
	});

	it('watches again after a stop in the same tick, as React does when it remounts an effect', async () => {
		app.store.dispatch(watchRequested({ streamId: 'bed-1' }));
		app.store.dispatch(watchStopped({ streamId: 'bed-1' }));
		app.store.dispatch(watchRequested({ streamId: 'bed-1' }));
		await until(() => sockets.length >= 1, 'a connection');
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(status().status).toBe('buffering');
		expect(players.at(-1)!.destroyed).toBe(false);
		sockets.at(-1)!.send(encodeViewerMessage({ type: 'stream', codec: CODEC }));
		await until(() => players.at(-1)!.resets.length === 1, 'the stream on the live connection');
	});

	it('survives a player that throws on append: the session ends, the player is destroyed, and it reconnects', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		appendFails = true;
		await watch();
		sockets[0]!.send(encodeViewerMessage({ type: 'stream', codec: CODEC }));
		sockets[0]!.send(Buffer.alloc(40));
		await until(() => sockets.length >= 2, 'a reconnect after the failed append');
		expect(players[0]!.destroyed).toBe(true);
		expect(logged).toHaveBeenCalled();
		appendFails = false;
		sockets[1]!.send(encodeViewerMessage({ type: 'stream', codec: CODEC }));
		sockets[1]!.send(Buffer.alloc(40));
		await until(() => players[1]!.appended.length === 1, 'media on the new connection');
		players[1]!.fire('playing');
		await until(() => status().status === 'live', 'live after the recovery');
		logged.mockRestore();
	});

	it('resets the backoff when a Stream that had played fails on append, and destroys the player', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		await watch();
		// A first connection that never plays fails: attempt 1.
		sockets[0]!.close();
		await until(() => sockets.length >= 2, 'the reconnect');
		// The second connection plays, then its append fails.
		sockets[1]!.send(encodeViewerMessage({ type: 'stream', codec: CODEC }));
		await until(() => players[1]!.resets.length === 1, 'the stream message');
		players[1]!.fire('playing');
		await until(() => status().status === 'live', 'live');
		await sleep(HEALTHY_MS);
		appendFails = true;
		sockets[1]!.send(Buffer.alloc(40));
		await until(() => players[1]!.destroyed, 'the session to end');
		// It played for a while, so the count starts over at 1. Without the reset it would continue from 1 to 2.
		expect(status().attempt).toBe(1);
		logged.mockRestore();
	});

	it('keeps backing off when every session plays for a moment and then fails', async () => {
		await watch();
		for (let round = 0; round < 4; round += 1) {
			const socket = sockets[round]!;
			socket.send(encodeViewerMessage({ type: 'stream', codec: CODEC }));
			await until(() => players[round]!.resets.length === 1, 'the stream message');
			players[round]!.fire('playing');
			await until(() => status().status === 'live', 'live');
			// It fails well inside the healthy time, as a cached GOP that decodes once and then errors does.
			players[round]!.fire('failed');
			await until(() => sockets.length === round + 2, 'the reconnect');
		}
		// Every round played, yet the count kept growing: a reset on each round would leave it at 1.
		expect(status().attempt).toBeGreaterThanOrEqual(4);
	});

	it('destroys the player when connecting throws, and reconnects', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const original = app;
		app.stop();
		let first = true;
		app = createAppStore({
			...deps(),
			gatewayUrl: () => {
				if (first) {
					first = false;
					throw new Error('no gateway url');
				}
				return deps().gatewayUrl();
			},
		});
		await watch();
		expect(original).not.toBe(app);
		expect(players[0]!.destroyed).toBe(true);
		await until(() => players.length >= 2, 'a second player after the retry');
		expect(players[1]!.destroyed).toBe(false);
		logged.mockRestore();
	});

	it('starts one watcher per Stream: a second request while one runs opens no second socket or player', async () => {
		await watch();
		sockets[0]!.send(encodeViewerMessage({ type: 'stream', codec: CODEC }));
		await until(() => players[0]!.resets.length === 1, 'the stream message');
		players[0]!.fire('playing');
		await until(() => status().status === 'live', 'live');
		app.store.dispatch(watchRequested({ streamId: 'bed-1' }));
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(sockets).toHaveLength(1);
		expect(players).toHaveLength(1);
		// The duplicate request does not knock a live Stream back to buffering.
		expect(status().status).toBe('live');
		app.store.dispatch(watchStopped({ streamId: 'bed-1' }));
		await until(() => players[0]!.destroyed, 'the one player to be destroyed');
	});

	it('watches the 720p feed of a Bed on its own path, element and state, beside the warm 360p feed', async () => {
		registerVideo('bed-1', {} as HTMLVideoElement, '720p');
		await watch();
		app.store.dispatch(watchRequested({ streamId: 'bed-1', rendition: '720p' }));
		await until(() => sockets.length >= 2, 'the 720p connection');
		expect(requests.map((request) => request.url).toSorted()).toEqual(['/streams/bed-1', '/streams/bed-1/720p']);
		expect(players).toHaveLength(2);

		const hdIndex = requests.findIndex((request) => request.url === '/streams/bed-1/720p');
		sockets[hdIndex]!.send(encodeViewerMessage({ type: 'stream', codec: 'avc1.42C01F' }));
		await until(() => players[hdIndex]!.resets.length === 1, 'the 720p stream message');
		players[hdIndex]!.fire('playing');
		await until(() => selectStream(app.store.getState(), 'bed-1', '720p').status === 'live', '720p live');
		// The 360p feed is untouched by what 720p did.
		expect(status().status).toBe('buffering');
		expect(players[1 - hdIndex]!.resets).toEqual([]);

		// Stopping 720p (Focus left) closes only its socket and player.
		app.store.dispatch(watchStopped({ streamId: 'bed-1', rendition: '720p' }));
		await until(() => players[hdIndex]!.destroyed, 'the 720p player to be destroyed');
		expect(players[1 - hdIndex]!.destroyed).toBe(false);
		expect(sockets[1 - hdIndex]!.readyState).toBe(sockets[1 - hdIndex]!.OPEN);
		expect(app.store.getState().streams['bed-1/720p']).toBeUndefined();
		expect(app.store.getState().streams['bed-1']).toBeDefined();
	});

	it('shows offline and opens no connection for a 720p feed whose element is not mounted', async () => {
		app.store.dispatch(watchRequested({ streamId: 'bed-9', rendition: '720p' }));
		await until(() => selectStream(app.store.getState(), 'bed-9', '720p').status === 'offline', 'offline');
		expect(requests).toHaveLength(0);
	});

	it('restarts the session at the live edge when the player says its buffer cannot take more video', async () => {
		await watch();
		sockets[0]!.send(encodeViewerMessage({ type: 'stream', codec: CODEC }));
		await until(() => players[0]!.resets.length === 1, 'the stream message');
		players[0]!.fire('playing');
		await until(() => status().status === 'live', 'live');
		players[0]!.fire('failed');
		await until(() => players[0]!.destroyed, 'the failed session to end');
		await until(() => sockets.length === 2, 'a new connection at the live edge');
		expect(players).toHaveLength(2);
		expect(status().status).toBe('reconnecting');
		sockets[1]!.send(encodeViewerMessage({ type: 'stream', codec: CODEC }));
		await until(() => players[1]!.resets.length === 1, 'the new stream');
		players[1]!.fire('playing');
		await until(() => status().status === 'live', 'live again');
	});

	it('shows offline and opens no connection when nobody is signed in', async () => {
		token = undefined;
		app.store.dispatch(watchRequested({ streamId: 'bed-1' }));
		await until(() => status().status === 'offline', 'offline');
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(requests).toHaveLength(0);
	});

	it.each([1008, 4401, 4403])('marks the stream unauthorized and stops retrying on close code %d', async (code) => {
		await watch();
		sockets[0]!.close(code, 'unauthorized');
		await until(() => status().status === 'unauthorized', 'unauthorized');
		// Backoff maxDelay is 10ms in this test suite; waiting 100ms proves the retry loop terminated.
		await sleep(100);
		expect(requests).toHaveLength(1);
	});
});
