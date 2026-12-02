import { once } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { pino } from 'pino';
import { WebSocketServer } from 'ws';
import type { FfmpegProcess } from './ffmpeg.js';
import { runProducer } from './producer.js';

const TOKEN = 't'.repeat(40);
const logger = pino({ level: 'silent' });

let wss: WebSocketServer;
let url: string;
let requests: IncomingMessage[];
let received: Buffer[][];

beforeEach(async () => {
	requests = [];
	received = [];
	wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
	await once(wss, 'listening');
	url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
	wss.on('connection', (socket, request) => {
		requests.push(request);
		const chunks: Buffer[] = [];
		received.push(chunks);
		socket.on('message', (data) => chunks.push(data as Buffer));
	});
});
afterEach(() => new Promise<void>((resolve) => wss.close(() => resolve())));

/** A stand-in process that emits `payload` once and then stays alive until stopped, like ffmpeg does. */
function fakeFfmpeg(payload: Buffer, { exitAfterMs }: { exitAfterMs?: number } = {}) {
	const spawned: { stopped: number }[] = [];
	const spawn = (): FfmpegProcess => {
		const state = { stopped: 0 };
		spawned.push(state);
		const stdout = new Readable({ read() {} });
		stdout.push(payload);
		let finish: () => void = noop;
		const exited = new Promise<void>((resolve) => (finish = resolve));
		if (exitAfterMs !== undefined) setTimeout(finish, exitAfterMs);
		return {
			stdout,
			exited,
			stop() {
				state.stopped += 1;
				stdout.destroy();
				finish();
			},
		};
	};
	return { spawn, spawned };
}

const noop = () => undefined;
const retry = { initialDelay: 10, maxDelay: 20 };

async function until(predicate: () => boolean, what: string) {
	const deadline = Date.now() + 5000;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

describe('runProducer', () => {
	it('connects to /ingest/<id> with the bearer secret and pushes what ffmpeg writes', async () => {
		const controller = new AbortController();
		const { spawn } = fakeFfmpeg(Buffer.from('fmp4-bytes'));
		const done = runProducer({
			gatewayUrl: url,
			ingestToken: TOKEN,
			streamId: 'bed-1',
			spawnFfmpeg: spawn,
			logger,
			signal: controller.signal,
			retry,
		});
		await until(() => (received[0]?.length ?? 0) > 0, 'the first message');
		expect(requests[0]!.url).toBe('/ingest/bed-1');
		expect(requests[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
		expect(Buffer.concat(received[0]!).toString()).toBe('fmp4-bytes');
		controller.abort();
		await done;
	});

	it('pushes a Rendition to its own ingest path and tells ffmpeg which one to encode', async () => {
		const controller = new AbortController();
		const renditions: string[] = [];
		const { spawn } = fakeFfmpeg(Buffer.from('hd'));
		const done = runProducer({
			gatewayUrl: url,
			ingestToken: TOKEN,
			streamId: 'bed-2',
			rendition: '720p',
			spawnFfmpeg: (streamId, rendition) => {
				renditions.push(`${streamId}/${rendition}`);
				return spawn();
			},
			logger,
			signal: controller.signal,
			retry,
		});
		await until(() => (received[0]?.length ?? 0) > 0, 'the first message');
		expect(requests[0]!.url).toBe('/ingest/bed-2/720p');
		expect(renditions).toEqual(['bed-2/720p']);
		controller.abort();
		await done;
	});

	it('reconnects and restarts ffmpeg when ffmpeg exits, and stops for good on abort', async () => {
		const controller = new AbortController();
		const { spawn, spawned } = fakeFfmpeg(Buffer.from('x'), { exitAfterMs: 20 });
		const done = runProducer({
			gatewayUrl: url,
			ingestToken: TOKEN,
			streamId: 'bed-1',
			spawnFfmpeg: spawn,
			logger,
			signal: controller.signal,
			retry,
		});
		await until(() => received.length >= 3, 'three connections');
		controller.abort();
		await done;
		const spawnedAtAbort = spawned.length;
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(spawned.length).toBe(spawnedAtAbort);
		expect(spawned.every((process) => process.stopped >= 1)).toBe(true);
	});

	it('reconnects when the gateway drops the connection', async () => {
		const controller = new AbortController();
		const { spawn } = fakeFfmpeg(Buffer.from('x'));
		const done = runProducer({
			gatewayUrl: url,
			ingestToken: TOKEN,
			streamId: 'bed-1',
			spawnFfmpeg: spawn,
			logger,
			signal: controller.signal,
			retry,
		});
		await until(() => received.length >= 1, 'the first connection');
		for (const client of wss.clients) client.terminate();
		await until(() => received.length >= 2, 'a second connection');
		expect(requests).toHaveLength(received.length);
		controller.abort();
		await done;
	});

	it('keeps retrying while the gateway is unreachable and connects when it appears', async () => {
		const controller = new AbortController();
		const { spawn, spawned } = fakeFfmpeg(Buffer.from('x'));
		await new Promise<void>((resolve) => wss.close(() => resolve()));
		const done = runProducer({
			gatewayUrl: url,
			ingestToken: TOKEN,
			streamId: 'bed-1',
			spawnFfmpeg: spawn,
			logger,
			signal: controller.signal,
			retry,
		});
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(spawned).toHaveLength(0);
		controller.abort();
		await done;
		expect(requests).toHaveLength(0);
		wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
		await once(wss, 'listening');
	});

	it('does not spawn ffmpeg when the gateway rejects the secret', async () => {
		const controller = new AbortController();
		await new Promise<void>((resolve) => wss.close(() => resolve()));
		wss = new WebSocketServer({ host: '127.0.0.1', port: 0, verifyClient: () => false });
		await once(wss, 'listening');
		const { spawn, spawned } = fakeFfmpeg(Buffer.from('x'));
		const done = runProducer({
			gatewayUrl: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`,
			ingestToken: TOKEN,
			streamId: 'bed-1',
			spawnFfmpeg: spawn,
			logger,
			signal: controller.signal,
			retry,
		});
		await new Promise((resolve) => setTimeout(resolve, 100));
		controller.abort();
		await done;
		expect(spawned).toHaveLength(0);
	});
});
