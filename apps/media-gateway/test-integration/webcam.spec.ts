import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { containerRunArgs, runFfmpeg, UPLOAD_CEILING } from '@teleward/ffmpeg';
import type { EncounterId } from '@teleward/media-protocol';
import { decodeJwt } from 'jose';
import type { Transcoder } from '../src/upload.js';
import { transcodeArgs } from '../src/upload.js';
import { openUpload, openWatch, startGateway, type Harness, type Recorder } from '../test-support/harness.js';

// The patient webcam path with nothing faked but the api: the real ffmpeg from the pinned container image re-encodes a
// recorded fixture of each container a browser records (fragmented MP4 with H.264, WebM with VP8) into the Stream
// the grid plays, through the real gateway to a real WebSocket watcher. `CONTAINER_ENGINE=podman` locally, docker in CI.
const engine = process.env.CONTAINER_ENGINE === 'podman' ? 'podman' : 'docker';
const fixture = (name: string) => readFileSync(new URL(`../test/fixtures/${name}`, import.meta.url));
const ENCOUNTER = '019b0f3c-3a2b-7c4d-8e5f-0123456789aa' as EncounterId;
const LABEL = 'media-gateway-upload';

let harness: Harness;
let started: Transcoder[];
const open: { terminate(): void }[] = [];
const track = <T extends Recorder>(recorder: T): T => {
	open.push(recorder.socket);
	return recorder;
};

const boxType = (bytes: Buffer) => bytes.toString('latin1', 4, 8);
const fragmentsOf = (recorder: Recorder) =>
	recorder.messages.filter((message) => message.binary && boxType(message.bytes) === 'moof').length;

/** Containers of this test run that the engine still lists, running or not. */
const leftoverContainers = (): string[] =>
	execFileSync(engine, ['ps', '-a', '--filter', `name=teleward-${LABEL}`, '--format', '{{.Names}}'], {
		encoding: 'utf8',
	})
		.split('\n')
		.filter(Boolean);
/**
 * The engine may still list a container for a moment after `rm --force` returned (it removes an `--rm` container
 * asynchronously, and CI showed one listed right after the gateway closed). Gone means gone within a few seconds.
 */
const containersGone = (): Promise<void> =>
	waitUntil(() => leftoverContainers().length === 0, 'the containers to be gone', 15_000);
const processExists = (pid: number): boolean => spawnSync('ps', ['-p', String(pid)], { stdio: 'ignore' }).status === 0;

async function waitUntil(predicate: () => boolean, what: string, timeoutMs = 30_000) {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

/** Sends a recording the way MediaRecorder does: in chunks, with a pause between them. */
async function sendRecording(upload: Recorder, bytes: Buffer, chunkBytes = 8192, pauseMs = 5) {
	for (let at = 0; at < bytes.length; at += chunkBytes) {
		upload.socket.send(bytes.subarray(at, at + chunkBytes));
		await new Promise((resolve) => setTimeout(resolve, pauseMs));
	}
}

async function start(config: Parameters<typeof startGateway>[0] = {}) {
	harness = await startGateway({ consultationCheckMs: 60_000, uploadFirstFragmentMs: 20_000, ...config }, undefined, {
		authorizeConsultation: async (token) => ({
			outcome: 'allowed',
			role: decodeJwt(token).sub === 'patient' ? 'patient' : 'clinician',
		}),
		spawnTranscoder: (container) => {
			const transcoder = runFfmpeg({
				mode: 'container',
				engine,
				label: LABEL,
				args: transcodeArgs(container, 3600),
				stdin: 'pipe',
				ceiling: UPLOAD_CEILING,
			});
			started.push(transcoder);
			return transcoder;
		},
	});
}

beforeEach(() => {
	started = [];
});
afterEach(async () => {
	for (const socket of open.splice(0)) socket.terminate();
	await harness?.close();
});

describe.each([
	['fragmented MP4 with H.264 (Chromium and WebKit MediaRecorder)', 'webcam-avc1.mp4'],
	['WebM with VP8 (Firefox MediaRecorder)', 'webcam-vp8.webm'],
	['a non-fragmented MP4 with its moov first', 'webcam-plain.mp4'],
])('%s', (_name, file) => {
	it('arrives at the clinician as the Baseline H.264 fragmented MP4 a Bed tile plays', async () => {
		await start();
		const watch = track(await openWatch(harness, ENCOUNTER, await harness.token({ sub: 'doctor' })));
		const upload = track(await openUpload(harness, ENCOUNTER, await harness.token({ sub: 'patient' })));
		await sendRecording(upload, fixture(file));
		// The first image takes a container start; after that every second of video makes a GOP.
		await watch.waitFor(() => fragmentsOf(watch) >= 2, 'two GOPs from the transcoder', 60_000);
		expect(watch.trace[0]).toBe('text:{"type":"offline"}');
		const [control, init] = watch.messages.slice(1);
		// The same codec string as stream-sim's Beds, whatever the webcam sent: the tile needs no second code path.
		expect(control).toEqual({ binary: false, text: '{"type":"stream","codec":"avc1.42C01E"}' });
		expect(init!.binary && boxType(init!.bytes)).toBe('ftyp');
		expect(init!.binary && init!.bytes.includes('avc1')).toBe(true);
		expect(started).toHaveLength(1);
		expect(watch.closed).toBeUndefined();
		expect(upload.closed).toBeUndefined();
	}, 120_000);
});

/** What ffmpeg itself reads from a file inside its container, written to stdout. */
const readInside = (path: string): string =>
	spawnSync(
		engine,
		containerRunArgs(
			'teleward-media-gateway-upload-probe',
			[
				'-hide_banner',
				'-loglevel',
				'error',
				'-protocol_whitelist',
				'file',
				'-f',
				'rawvideo',
				'-video_size',
				'16x16',
			].concat(['-pixel_format', 'gray', '-i', path, '-c', 'copy', '-f', 'rawvideo', '-']),
			UPLOAD_CEILING,
		),
		{ encoding: 'latin1' },
	).stdout;

describe('the sandbox and the pace', () => {
	it('runs ffmpeg as a user that is not root, with the flags unit-tested in containerRunArgs', () => {
		// ffmpeg itself reads its own /proc status: the Uid line is what the process really runs as.
		const status = readInside('/proc/self/status');
		expect(/^Uid:\s+(\d+)/m.exec(status)?.[1]).toBe('65534');
		expect(/^NoNewPrivs:\s+1/m.test(status)).toBe(true);
	}, 60_000);

	it('mounts every writable tmpfs small and noexec, so a full /tmp cannot reach the memory limit', () => {
		const mounts = readInside('/proc/self/mountinfo');
		for (const [path, size] of [
			['/tmp', '16384k'],
			['/var/tmp', '1024k'],
			['/run', '1024k'],
		] as const) {
			const line = mounts.split('\n').find((entry) => entry.split(' ')[4] === path);
			expect(line, `a mount at ${path}`).toBeDefined();
			expect(line).toContain('noexec');
			expect(line).toContain(`size=${size}`);
		}
	}, 60_000);

	it('does not write faster than real time when the recording is sent in one burst', async () => {
		await start();
		const watch = track(await openWatch(harness, ENCOUNTER, await harness.token({ sub: 'doctor' })));
		const upload = track(await openUpload(harness, ENCOUNTER, await harness.token({ sub: 'patient' })));
		// Three seconds of video, handed over at once. Without `-re` ffmpeg encodes it at 200x and both GOPs arrive together.
		const bytes = fixture('webcam-avc1.mp4');
		for (let at = 0; at < bytes.length; at += 8192) upload.socket.send(bytes.subarray(at, at + 8192));
		await watch.waitFor(() => fragmentsOf(watch) >= 1, 'the first GOP', 60_000);
		const first = performance.now();
		await watch.waitFor(() => fragmentsOf(watch) >= 2, 'the second GOP', 30_000);
		// One GOP is one second of video: the second may not follow the first by much less than that.
		expect(performance.now() - first).toBeGreaterThan(600);
	}, 120_000);
});

describe('hostile uploads', () => {
	const avc1 = fixture('webcam-avc1.mp4');
	const webm = fixture('webcam-vp8.webm');
	/** ftyp, then a moov that claims to be bigger than the recording: the truncated box. */
	const truncated = Buffer.concat([
		avc1.subarray(0, 36),
		Buffer.from([0, 0x10, 0, 0]),
		Buffer.from('moov'),
		avc1.subarray(44, 400),
	]);

	/** What ffmpeg does with garbage after a valid header is its own business: it ends (1007) or waits (the deadline, 1011). */
	const table: [string, Buffer, number[]][] = [
		['a PNG', Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001', 'hex'), [1003]],
		['an MP4 header followed by random bytes', Buffer.concat([avc1.subarray(0, 36), randomBytes(4096)]), [1007, 1011]],
		['a WebM header followed by random bytes', Buffer.concat([webm.subarray(0, 40), randomBytes(4096)]), [1007, 1011]],
		[
			'an MP4 whose first box has size zero',
			Buffer.concat([Buffer.alloc(4), Buffer.from('ftyp'), randomBytes(2048)]),
			[1007, 1011],
		],
		[
			'an MP4 box of size 4 GiB',
			Buffer.concat([Buffer.from([0xff, 0xff, 0xff, 0xff]), Buffer.from('ftyp'), randomBytes(2048)]),
			[1007, 1011],
		],
	];
	it.each(table)(
		'closes %s',
		async (_name, bytes, codes) => {
			await start({ uploadFirstFragmentMs: 4000 });
			const upload = track(await openUpload(harness, ENCOUNTER, await harness.token({ sub: 'patient' })));
			upload.socket.send(bytes);
			await upload.waitFor(() => upload.closed !== undefined, 'the close', 30_000);
			expect(codes).toContain(upload.closed!.code);
			await Promise.all(started.map((transcoder) => transcoder.exited));
			await containersGone();
		},
		60_000,
	);

	it('closes a recording truncated inside a box once the first-fragment deadline passes, and removes the container', async () => {
		// ffmpeg waits for the rest of the moov on an open stdin: the gateway's own deadline ends it.
		await start({ uploadFirstFragmentMs: 4000 });
		const upload = track(await openUpload(harness, ENCOUNTER, await harness.token({ sub: 'patient' })));
		upload.socket.send(truncated);
		await upload.waitFor(() => upload.closed !== undefined, 'the close', 30_000);
		expect([1007, 1011]).toContain(upload.closed!.code);
		await started[0]!.exited;
		await containersGone();
	}, 60_000);
});

describe('no process outlives its upload', () => {
	it('kills ffmpeg and removes its container when the patient disconnects', async () => {
		await start();
		const watch = track(await openWatch(harness, ENCOUNTER, await harness.token({ sub: 'doctor' })));
		const upload = track(await openUpload(harness, ENCOUNTER, await harness.token({ sub: 'patient' })));
		await sendRecording(upload, fixture('webcam-avc1.mp4').subarray(0, 20_000));
		await waitUntil(() => started.length === 1 && started[0]!.pid !== undefined, 'the transcoder');
		const { pid } = started[0]!;
		expect(processExists(pid!)).toBe(true);
		await waitUntil(() => leftoverContainers().length === 1, 'the container', 60_000);

		upload.socket.terminate();
		await started[0]!.exited;
		// Nothing is left: the engine client is gone (a zombie would still show in `ps`) and so is the container.
		expect(processExists(pid!)).toBe(false);
		await containersGone();
		// The watcher is told the Stream is gone and keeps its socket.
		await watch.waitFor(() => watch.trace.at(-1) === 'text:{"type":"offline"}', 'offline');
	}, 120_000);

	it('kills ffmpeg when the gateway shuts down (SIGTERM runs this same close)', async () => {
		await start();
		const upload = track(await openUpload(harness, ENCOUNTER, await harness.token({ sub: 'patient' })));
		await sendRecording(upload, fixture('webcam-vp8.webm').subarray(0, 20_000));
		await waitUntil(() => started.length === 1 && started[0]!.pid !== undefined, 'the transcoder');
		const { pid } = started[0]!;
		await waitUntil(() => leftoverContainers().length === 1, 'the container', 60_000);
		await harness.close();
		expect(processExists(pid!)).toBe(false);
		await containersGone();
	}, 120_000);

	it('runs one ffmpeg for one Encounter even when the patient reconnects', async () => {
		await start();
		const first = track(await openUpload(harness, ENCOUNTER, await harness.token({ sub: 'patient' })));
		await sendRecording(first, fixture('webcam-avc1.mp4').subarray(0, 20_000));
		const second = track(await openUpload(harness, ENCOUNTER, await harness.token({ sub: 'patient' })));
		await sendRecording(second, fixture('webcam-avc1.mp4').subarray(0, 20_000));
		await first.waitFor(() => first.closed !== undefined, 'the first upload to be replaced');
		await started[0]!.exited;
		expect(started).toHaveLength(2);
		// `docker run` lists the second container a moment after the first one's removal; wait for it.
		await waitUntil(() => leftoverContainers().length === 1, 'the second container', 30_000);
	}, 120_000);
});
