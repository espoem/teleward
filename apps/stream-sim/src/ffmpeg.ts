import { Readable } from 'node:stream';
import {
	BUNDLED_FFMPEG,
	encodeArgs,
	FFMPEG_IMAGE,
	RENDITION_PROFILES,
	runFfmpeg,
	type FfmpegProcess as RunningFfmpeg,
} from '@teleward/ffmpeg';
import type { Rendition, StreamId } from '@teleward/media-protocol';
import type { Logger } from 'pino';

export { BUNDLED_FFMPEG, FFMPEG_IMAGE, RENDITION_PROFILES };

/** What the producer needs of ffmpeg: its output, a way to end it, and when it ended. */
export type FfmpegProcess = Pick<RunningFfmpeg, 'stdout' | 'stop' | 'exited'>;

const BOX_HEADER_BYTES = 8;
const MAX_BOX_BYTES = 4 * 1024 * 1024;
const IGNORED_BOXES = new Set(['free', 'skip', 'mfra']);

const DISTINCT_DURATIONS_SEC = [11, 17, 23, 29, 31, 37, 41, 43] as const;

function streamSeedIndex(streamId: StreamId): number {
	const bedMatch = /^bed-(\d+)$/.exec(streamId);
	if (bedMatch) return Math.max(0, Number.parseInt(bedMatch[1]!, 10) - 1);
	let hash = 0;
	for (let i = 0; i < streamId.length; i += 1) {
		hash = (hash * 31 + streamId.charCodeAt(i)) >>> 0;
	}
	return hash;
}

export function lavfiInputFor(rendition: Rendition = '360p', streamId?: StreamId, distinct = false): string {
	const { width, height, fps } = RENDITION_PROFILES[rendition];
	if (!distinct || !streamId) {
		return `testsrc2=size=${width}x${height}:rate=${fps}`;
	}
	const index = streamSeedIndex(streamId);
	const loopSeconds = DISTINCT_DURATIONS_SEC[index % DISTINCT_DURATIONS_SEC.length]!;
	switch (index % 4) {
		case 0:
			return `testsrc2=size=${width}x${height}:rate=${fps},hue=h=360*mod(t\\,${loopSeconds})/${loopSeconds}`;
		case 1:
			return `gradients=size=${width}x${height}:rate=${fps}:speed=${(1 / loopSeconds).toFixed(4)}:n=4:seed=${index + 1}`;
		case 2:
			return `life=size=${Math.max(80, Math.floor(width / 4))}x${Math.max(45, Math.floor(height / 4))}:rate=${fps}:ratio=0.15:stitch=1:seed=${index + 1},scale=${width}x${height}:flags=neighbor,hue=h=360*mod(t\\,${loopSeconds})/${loopSeconds}`;
		default:
			return `smptehdbars=size=${width}x${height}:rate=${fps},hue=h=360*mod(t\\,${loopSeconds})/${loopSeconds}`;
	}
}

/**
 * ffmpeg arguments for one Rendition of one synthetic Stream, written once. `frag_keyframe` cuts a fragment at every
 * keyframe, so each `moof`+`mdat` pair is one GOP; `empty_moov` puts the init segment first; `default_base_moof`
 * makes the fragments self-contained for MSE. Baseline level 3.0 gives the codec string `avc1.42C01E` and level 3.1
 * gives `avc1.42C01F`.
 */
export function ffmpegArgs(rendition: Rendition = '360p', streamId?: StreamId, distinct = false): string[] {
	const input = [
		'-hide_banner',
		'-loglevel',
		'error',
		'-re',
		'-f',
		'lavfi',
		'-i',
		lavfiInputFor(rendition, streamId, distinct),
	];
	return [...input, ...encodeArgs(rendition)];
}

export type SpawnFfmpeg = (streamId: StreamId, rendition: Rendition) => FfmpegProcess;

export interface FfmpegOptions {
	/** `container` runs the pinned image through `engine`; `binary` runs ffmpeg from the stream-sim image itself. */
	mode: 'container' | 'binary';
	engine: 'docker' | 'podman';
	logger: Logger;
	distinct?: boolean;
}

export function createFfmpegSpawner({ mode, engine, logger, distinct = false }: FfmpegOptions): SpawnFfmpeg {
	return (streamId, rendition) =>
		runFfmpeg({
			mode,
			engine,
			label: `stream-sim-${streamId}-${rendition}`,
			args: ffmpegArgs(rendition, streamId, distinct),
			stdin: 'ignore',
			onDiagnostic: (ffmpeg) => logger.warn({ streamId, rendition, ffmpeg }, 'ffmpeg'),
		});
}

interface Subscriber {
	stdout: Readable;
	stopped: boolean;
	hasInit: boolean;
	finish: () => void;
}

interface SharedEncoder {
	raw: FfmpegProcess;
	subscribers: Set<Subscriber>;
	initSegment: Buffer | undefined;
	lastFragment: Buffer | undefined;
}

/**
 * Shares one underlying ffmpeg process per Rendition across all synthetic Streams.
 *
 * When the encoder emits fragmented MP4 (`ftyp` + `moov`, then `moof` + `mdat` pairs), late-joining and reconnecting
 * producers receive the cached init segment and latest GOP before live fragments so every WebSocket carries a valid,
 * box-aligned fMP4 stream. Stopping one producer leaves the others running; stopping the last producer stops ffmpeg
 * and waits for it to exit.
 */
export function createFanoutSpawner(spawn: SpawnFfmpeg): SpawnFfmpeg {
	const encoders = new Map<Rendition, SharedEncoder>();

	function startEncoder(streamId: StreamId, rendition: Rendition): SharedEncoder {
		const raw = spawn(streamId, rendition);
		const shared: SharedEncoder = {
			raw,
			subscribers: new Set(),
			initSegment: undefined,
			lastFragment: undefined,
		};
		encoders.set(rendition, shared);

		let mode: 'detect' | 'fmp4' | 'raw' = 'detect';
		let buffer: Buffer = Buffer.alloc(0);
		let ftyp: Buffer | undefined;
		let pendingMoof: Buffer | undefined;

		const broadcastRaw = (chunk: Buffer) => {
			for (const sub of shared.subscribers) {
				if (!sub.stopped) sub.stdout.push(chunk);
			}
		};

		const broadcastInit = (init: Buffer) => {
			shared.initSegment = init;
			for (const sub of shared.subscribers) {
				if (!sub.stopped && !sub.hasInit) {
					sub.hasInit = true;
					sub.stdout.push(init);
				}
			}
		};

		const broadcastFragment = (fragment: Buffer) => {
			shared.lastFragment = fragment;
			for (const sub of shared.subscribers) {
				if (!sub.stopped && sub.hasInit) sub.stdout.push(fragment);
			}
		};

		const fallBackToRaw = () => {
			mode = 'raw';
			if (buffer.length > 0) {
				const pending = buffer;
				buffer = Buffer.alloc(0);
				broadcastRaw(pending);
			}
		};

		raw.stdout.on('data', (chunk: Buffer) => {
			if (mode === 'raw') {
				broadcastRaw(chunk);
				return;
			}
			buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
			if (mode === 'detect') {
				if (buffer.length < BOX_HEADER_BYTES) return;
				const size = buffer.readUInt32BE(0);
				const type = buffer.toString('latin1', 4, 8);
				if (type === 'ftyp' && size >= BOX_HEADER_BYTES && size <= MAX_BOX_BYTES) {
					mode = 'fmp4';
				} else {
					fallBackToRaw();
					return;
				}
			}
			while (buffer.length >= BOX_HEADER_BYTES) {
				const size = buffer.readUInt32BE(0);
				if (size < BOX_HEADER_BYTES || size > MAX_BOX_BYTES) {
					fallBackToRaw();
					return;
				}
				if (buffer.length < size) return;
				const type = buffer.toString('latin1', 4, 8);
				const box = buffer.subarray(0, size);
				buffer = buffer.subarray(size);

				if (shared.initSegment === undefined) {
					if (ftyp === undefined) {
						if (type !== 'ftyp') {
							fallBackToRaw();
							return;
						}
						ftyp = box;
					} else if (type === 'moov') {
						broadcastInit(Buffer.concat([ftyp, box]));
						ftyp = undefined;
					} else {
						fallBackToRaw();
						return;
					}
					continue;
				}

				if (IGNORED_BOXES.has(type)) continue;
				if (type === 'moof') {
					pendingMoof = box;
				} else if (type === 'mdat' && pendingMoof !== undefined) {
					const fragment = Buffer.concat([pendingMoof, box]);
					pendingMoof = undefined;
					broadcastFragment(fragment);
				}
			}
		});

		void raw.exited.then(() => {
			if (encoders.get(rendition) === shared) encoders.delete(rendition);
			const remaining = [...shared.subscribers];
			shared.subscribers.clear();
			for (const sub of remaining) {
				sub.stopped = true;
				sub.stdout.destroy();
				sub.finish();
			}
		});

		return shared;
	}

	return (streamId, rendition) => {
		const shared = encoders.get(rendition) ?? startEncoder(streamId, rendition);
		const stdout = new Readable({ read() {} });
		const { promise: exited, resolve: finish } = Promise.withResolvers<void>();
		const sub: Subscriber = { stdout, stopped: false, hasInit: false, finish };
		shared.subscribers.add(sub);

		if (shared.initSegment !== undefined) {
			sub.hasInit = true;
			stdout.push(shared.initSegment);
			if (shared.lastFragment !== undefined) stdout.push(shared.lastFragment);
		}

		return {
			stdout,
			exited,
			stop() {
				if (sub.stopped) return;
				sub.stopped = true;
				shared.subscribers.delete(sub);
				stdout.destroy();
				if (shared.subscribers.size === 0) {
					if (encoders.get(rendition) === shared) encoders.delete(rendition);
					shared.raw.stop();
					void shared.raw.exited.then(() => sub.finish());
				} else {
					sub.finish();
				}
			},
		};
	};
}
