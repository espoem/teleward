import { createFfmpegSpawner, runProducer } from '@teleward/stream-sim';
import { pino } from 'pino';
import { WebSocket } from 'ws';
import { INGEST_TOKEN, openViewer, startGateway, type Harness, type Recorder } from '../test-support/harness.js';

// The whole media path with nothing faked: real ffmpeg from the pinned container image, the stream-sim producer,
// the gateway, and WebSocket viewers. Needs a container engine: `CONTAINER_ENGINE=podman` locally, docker in CI.
const engine = process.env.CONTAINER_ENGINE === 'podman' ? 'podman' : 'docker';

const boxType = (bytes: Buffer) => bytes.toString('latin1', 4, 8);
const fragmentsOf = (recorder: Recorder) =>
	recorder.messages.filter((message) => message.binary && boxType(message.bytes) === 'moof').length;

describe('stream-sim to media-gateway to viewer', () => {
	let harness: Harness;
	let stopProducer: AbortController;
	let producer: Promise<void>;
	let producerHd: Promise<void>;

	beforeAll(async () => {
		harness = await startGateway({ pingIntervalMs: 1000 });
		stopProducer = new AbortController();
		const logger = pino({ level: 'warn' });
		const spawnFfmpeg = createFfmpegSpawner({ mode: 'container', engine, logger });
		const options = {
			gatewayUrl: harness.url,
			ingestToken: INGEST_TOKEN,
			streamId: 'bed-1',
			spawnFfmpeg,
			logger,
		} as const;
		producer = runProducer({ ...options, signal: stopProducer.signal });
		producerHd = runProducer({ ...options, rendition: '720p', signal: stopProducer.signal });
	});

	afterAll(async () => {
		stopProducer.abort();
		await Promise.all([producer, producerHd]);
		await harness.close();
	});

	it('serves H.264 fragmented MP4, one GOP per second, with the codec the player needs', async () => {
		const early = await openViewer(harness, 'bed-1');
		// The first image can take a while: the engine starts a container, and the first GOP needs a second of video.
		await early.waitFor(() => fragmentsOf(early) >= 3, 'three GOPs from ffmpeg', 40_000);

		// This viewer joined before ffmpeg had written anything, so it first heard that the Stream was offline.
		expect(early.trace[0]).toBe('text:{"type":"offline"}');
		const [control, init, ...fragments] = early.messages.slice(1);
		expect(control).toMatchObject({ binary: false, text: '{"type":"stream","codec":"avc1.42C01E"}' });
		expect(init).toMatchObject({ binary: true });
		const initBytes = (init as { bytes: Buffer }).bytes;
		expect(boxType(initBytes)).toBe('ftyp');
		expect(initBytes.includes('moov')).toBe(true);
		expect(initBytes.includes('avc1')).toBe(true);
		for (const fragment of fragments) expect(fragment.binary && boxType(fragment.bytes)).toBe('moof');
	});

	it('gives a late joiner the init segment and the last GOP within a fraction of a GOP', async () => {
		const early = await openViewer(harness, 'bed-1');
		await early.waitFor(() => fragmentsOf(early) >= 2, 'a GOP in the cache', 40_000);

		const joinedAt = Date.now();
		const late = await openViewer(harness, 'bed-1');
		await late.waitFor(() => late.messages.length >= 3, 'init and the last GOP');
		const joinTimeMs = Date.now() - joinedAt;

		// The Stream is one GOP long per second; a viewer must not wait for the next GOP to start playing.
		expect(joinTimeMs).toBeLessThan(500);
		expect(late.trace[0]).toBe('text:{"type":"stream","codec":"avc1.42C01E"}');
		const [, init, gop] = late.messages as [unknown, { bytes: Buffer }, { bytes: Buffer }];
		expect(boxType(init.bytes)).toBe('ftyp');
		expect(boxType(gop.bytes)).toBe('moof');
		// The GOP the late joiner got is one the early viewer received too: it is the cached last GOP, not a copy.
		const earlyGops = early.messages.filter((message) => message.binary && boxType(message.bytes) === 'moof');
		expect(earlyGops.some((message) => message.binary && message.bytes.equals(gop.bytes))).toBe(true);
	});

	it('serves 720p as its own level 3.1 Stream, and a late joiner gets it from the cache', async () => {
		const early = await openViewer(harness, 'bed-1', {}, '720p');
		await early.waitFor(() => fragmentsOf(early) >= 2, 'two 720p GOPs', 40_000);
		const stream = early.messages.find((message) => !message.binary && message.text.includes('"stream"'));
		expect(stream).toMatchObject({ text: '{"type":"stream","codec":"avc1.42C01F"}' });
		const initBytes = early.messages.find((message) => message.binary && boxType(message.bytes) === 'ftyp');
		// The avcC box inside the init segment carries the 1280x720 sample entry.
		expect(initBytes?.binary && initBytes.bytes.readUInt16BE(initBytes.bytes.indexOf('avc1') + 4 + 24)).toBe(1280);

		const late = await openViewer(harness, 'bed-1', {}, '720p');
		await late.waitFor(() => late.messages.length >= 3, 'init and the last 720p GOP');
		expect(late.trace[0]).toBe('text:{"type":"stream","codec":"avc1.42C01F"}');
		expect(late.messages[2]).toMatchObject({ binary: true });
	});

	it('pings viewers while media flows', async () => {
		const watching = await openViewer(harness, 'bed-1');
		await watching.waitFor(() => watching.pings.length >= 2, 'two pings', 10_000);
		expect(watching.socket.readyState).toBe(WebSocket.OPEN);
	});

	it('tells viewers the Stream is offline when the producer stops', async () => {
		const watching = await openViewer(harness, 'bed-1');
		await watching.waitFor(() => fragmentsOf(watching) >= 1, 'a GOP', 40_000);
		stopProducer.abort();
		await Promise.all([producer, producerHd]);
		await watching.waitFor(() => watching.trace.at(-1) === 'text:{"type":"offline"}', 'the offline message', 10_000);
		expect(watching.socket.readyState).toBe(WebSocket.OPEN);
	});
});
