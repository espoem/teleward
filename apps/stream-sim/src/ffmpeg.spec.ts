import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import type { Rendition, StreamId } from '@teleward/media-protocol';
import {
	createFanoutSpawner,
	FFMPEG_IMAGE,
	ffmpegArgs,
	lavfiInputFor,
	RENDITION_PROFILES,
	type FfmpegProcess,
} from './ffmpeg.js';

const dockerfile = readFileSync(new URL('../../../deploy/stream-sim.Dockerfile', import.meta.url), 'utf8');

function box(type: string, payload: string): Buffer {
	const body = Buffer.from(payload);
	const header = Buffer.alloc(8);
	header.writeUInt32BE(8 + body.length, 0);
	header.write(type, 4, 4, 'latin1');
	return Buffer.concat([header, body]);
}

interface FakeRaw {
	rendition: Rendition;
	stdout: Readable;
	stopped: number;
	finish: () => void;
}

function fakeRawSpawner() {
	const spawned: FakeRaw[] = [];
	const spawn = (_streamId: StreamId, rendition: Rendition): FfmpegProcess => {
		const stdout = new Readable({ read() {} });
		const { promise: exited, resolve: finish } = Promise.withResolvers<void>();
		const record: FakeRaw = { rendition, stdout, stopped: 0, finish };
		spawned.push(record);
		return {
			stdout,
			exited,
			stop() {
				record.stopped += 1;
				stdout.destroy();
				finish();
			},
		};
	};
	return { spawn, spawned };
}

function collect(stream: Readable): Buffer[] {
	const chunks: Buffer[] = [];
	stream.on('data', (chunk: Buffer) => chunks.push(chunk));
	return chunks;
}

describe('FFMPEG_IMAGE', () => {
	it('is pinned by a sha256 digest', () => {
		expect(FFMPEG_IMAGE).toMatch(/^docker\.io\/mwader\/static-ffmpeg@sha256:[0-9a-f]{64}$/);
	});

	it('is the digest deploy/stream-sim.Dockerfile copies ffmpeg from', () => {
		const digest = FFMPEG_IMAGE.split('@')[1];
		expect(dockerfile).toContain(`FROM docker.io/mwader/static-ffmpeg:9.1@${digest} AS ffmpeg`);
	});
});

describe('ffmpegArgs', () => {
	const args = ffmpegArgs();
	const after = (flag: string) => args[args.indexOf(flag) + 1];

	it('encodes the 360p grid Rendition as baseline H.264 with a one-second GOP', () => {
		expect(after('-i')).toBe('testsrc2=size=640x360:rate=25');
		expect(after('-profile:v')).toBe('baseline');
		expect(after('-level')).toBe('3.0');
		expect(after('-g')).toBe(String(RENDITION_PROFILES['360p'].fps * RENDITION_PROFILES['360p'].gopSeconds));
		expect(after('-keyint_min')).toBe(after('-g'));
		expect(after('-sc_threshold')).toBe('0');
	});

	it('encodes the 720p Focus Rendition at level 3.1 with the same one-second GOP', () => {
		const hd = ffmpegArgs('720p');
		const hdAfter = (flag: string) => hd[hd.indexOf(flag) + 1];
		expect(hdAfter('-i')).toBe('testsrc2=size=1280x720:rate=25');
		expect(hdAfter('-profile:v')).toBe('baseline');
		// 1280x720 is 3600 macroblocks; level 3.0 stops at 1620, so 3.0 would not decode.
		expect(hdAfter('-level')).toBe('3.1');
		expect(hdAfter('-g')).toBe('25');
		expect(hdAfter('-keyint_min')).toBe('25');
		expect(Number.parseInt(hdAfter('-b:v')!)).toBeGreaterThan(Number.parseInt(after('-b:v')!));
	});

	it('writes one fragment per keyframe, with the init segment first, to stdout', () => {
		expect(after('-movflags')).toBe('frag_keyframe+empty_moov+default_base_moof');
		expect(args.at(-1)).toBe('pipe:1');
	});

	it('runs in real time, so late joiners see a live Stream rather than a burst', () => {
		expect(args).toContain('-re');
	});

	it('assigns distinct visual sources and loop durations per bed when distinct=true', () => {
		const beds: StreamId[] = ['bed-1', 'bed-2', 'bed-3', 'bed-4'];
		const inputs = beds.map((bed) => lavfiInputFor('360p', bed, true));
		expect(new Set(inputs).size).toBe(4);
		expect(inputs[0]).toContain('testsrc2=');
		expect(inputs[0]).toContain('11');
		expect(inputs[1]).toContain('gradients=');
		expect(inputs[1]).toContain((1 / 17).toFixed(4));
		expect(inputs[2]).toContain('life=');
		expect(inputs[2]).toContain('23');
		expect(inputs[3]).toContain('smptehdbars=');
		expect(inputs[3]).toContain('29');
	});

	it('keeps shared testsrc2 source when distinct=false (CI fanout default)', () => {
		const beds: StreamId[] = ['bed-1', 'bed-2', 'bed-3', 'bed-4'];
		const inputs = beds.map((bed) => lavfiInputFor('360p', bed, false));
		expect(new Set(inputs).size).toBe(1);
		expect(inputs[0]).toBe('testsrc2=size=640x360:rate=25');
	});
});

describe('createFanoutSpawner', () => {
	it('spawns one encoder per rendition across four beds (2 encoders instead of 8)', async () => {
		const { spawn, spawned } = fakeRawSpawner();
		const fanout = createFanoutSpawner(spawn);
		const beds: StreamId[] = ['bed-1', 'bed-2', 'bed-3', 'bed-4'];
		const handles = beds.flatMap((bed) => [fanout(bed, '360p'), fanout(bed, '720p')]);

		expect(spawned).toHaveLength(2);
		expect(spawned.map((entry) => entry.rendition)).toEqual(['360p', '720p']);

		for (const handle of handles) handle.stop();
		await Promise.all(handles.map((handle) => handle.exited));
		expect(spawned.every((entry) => entry.stopped === 1)).toBe(true);
	});

	it('replays ftyp+moov and latest moof+mdat to late joiners and survives split chunks', async () => {
		const { spawn, spawned } = fakeRawSpawner();
		const fanout = createFanoutSpawner(spawn);
		const first = fanout('bed-1', '360p');
		const firstChunks = collect(first.stdout);

		const ftyp = box('ftyp', 'isom');
		const moov = box('moov', 'track');
		const gop1 = Buffer.concat([box('moof', 'seq1'), box('mdat', 'frame1')]);
		const gop2 = Buffer.concat([box('moof', 'seq2'), box('mdat', 'frame2')]);

		// Feed init + gop1 split across awkward byte boundaries.
		const initial = Buffer.concat([ftyp, moov, gop1]);
		spawned[0]!.stdout.push(initial.subarray(0, 5));
		spawned[0]!.stdout.push(initial.subarray(5, 19));
		spawned[0]!.stdout.push(initial.subarray(19));
		await new Promise((resolve) => setImmediate(resolve));

		// Late joiner connects after init + gop1 were already emitted.
		const late = fanout('bed-2', '360p');
		const lateChunks = collect(late.stdout);
		spawned[0]!.stdout.push(gop2);
		await new Promise((resolve) => setImmediate(resolve));

		const expected = Buffer.concat([ftyp, moov, gop1, gop2]);
		expect(Buffer.concat(firstChunks)).toEqual(expected);
		expect(Buffer.concat(lateChunks)).toEqual(expected);
		expect(spawned).toHaveLength(1);

		first.stop();
		await first.exited;
		// Underlying encoder stays alive while bed-2 is still attached.
		expect(spawned[0]!.stopped).toBe(0);

		late.stop();
		await late.exited;
		expect(spawned[0]!.stopped).toBe(1);
	});

	it('notifies all subscribers when the underlying encoder exits and spawns a fresh one on reconnect', async () => {
		const { spawn, spawned } = fakeRawSpawner();
		const fanout = createFanoutSpawner(spawn);
		const a = fanout('bed-1', '360p');
		const b = fanout('bed-2', '360p');

		spawned[0]!.finish();
		await Promise.all([a.exited, b.exited]);

		const c = fanout('bed-1', '360p');
		expect(spawned).toHaveLength(2);
		c.stop();
		await c.exited;
	});

	it('falls back to raw pass-through when the encoder does not emit fMP4 boxes', async () => {
		const { spawn, spawned } = fakeRawSpawner();
		const fanout = createFanoutSpawner(spawn);
		const a = fanout('bed-1', '360p');
		const b = fanout('bed-2', '360p');
		const chunksA = collect(a.stdout);
		const chunksB = collect(b.stdout);

		spawned[0]!.stdout.push(Buffer.from('raw-stream-payload'));
		await new Promise((resolve) => setImmediate(resolve));

		expect(Buffer.concat(chunksA).toString()).toBe('raw-stream-payload');
		expect(Buffer.concat(chunksB).toString()).toBe('raw-stream-payload');

		a.stop();
		b.stop();
		await Promise.all([a.exited, b.exited]);
	});
});
