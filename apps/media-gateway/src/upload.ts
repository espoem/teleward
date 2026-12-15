import { encodeArgs, RENDITION_PROFILES, type FfmpegProcess } from '@teleward/ffmpeg';
import type { Logger } from 'pino';
import { WebSocket } from 'ws';
import { Fmp4FormatError, Fmp4Splitter } from './fmp4.js';
import type { LiveStream } from './stream.js';

// A patient's browser records its webcam with MediaRecorder and sends the chunks here (docs/adr/0015). The two
// containers a browser records (fragmented MP4 with H.264, and WebM with VP8) are not what the grid plays, and their
// fragments do not start at keyframes, which the late-joiner cache needs. So every upload is re-encoded by ffmpeg, in
// the pinned container image, to the 360p Baseline H.264 fragmented MP4 every Bed tile already plays. One ffmpeg per
// upload connection; it is the only thing that ever parses the patient's bytes.

export type UploadContainer = 'mp4' | 'webm';

/** The transcoder one upload talks to: bytes in, normalised fragmented MP4 out. */
export type Transcoder = Pick<FfmpegProcess, 'stdin' | 'stdout' | 'stop' | 'exited' | 'pid'>;
export type SpawnTranscoder = (container: UploadContainer) => Transcoder;

const CLOSE_UNSUPPORTED_DATA = 1003;
const CLOSE_INVALID_DATA = 1007;
const CLOSE_INTERNAL_ERROR = 1011;
const CLOSE_POLICY_VIOLATION = 1008;

/** The bytes needed to tell the two containers apart: an MP4 `ftyp` box header, or the four EBML magic bytes. */
const SNIFF_BYTES = 12;
const EBML_MAGIC = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
const BITRATE_WINDOW_MS = 5000;
const WATCHDOG_MS = 250;

/** The container of a recording from its first bytes, or `undefined` when it is neither fragmented MP4 nor WebM. */
export function containerOf(head: Uint8Array): UploadContainer | undefined {
	if (head.length < SNIFF_BYTES) return undefined;
	const bytes = Buffer.from(head.buffer, head.byteOffset, SNIFF_BYTES);
	if (bytes.toString('latin1', 4, 8) === 'ftyp') return 'mp4';
	if (bytes.subarray(0, 4).equals(EBML_MAGIC)) return 'webm';
	return undefined;
}

/**
 * The picture a Bed tile plays, whatever the webcam sends: letterboxed into 640x360 at 25 fps. `-f` pins the demuxer, so
 * ffmpeg does not guess a format from hostile bytes, and `-protocol_whitelist pipe` leaves it nothing but stdin to open.
 */
export function transcodeArgs(container: UploadContainer, maxSeconds: number): string[] {
	const { width, height, fps } = RENDITION_PROFILES['360p'];
	const input = [
		'-hide_banner',
		'-loglevel',
		'error',
		'-protocol_whitelist',
		'pipe',
		// Pace to the input's own clock: a file sent in a burst, or timestamps that run fast, come out at real time and not
		// at CPU speed. A live recording is already real time, so this costs a live upload nothing.
		'-re',
		'-f',
		container,
		// Probe little: the first fragment of a live recording is all there is to look at.
		'-probesize',
		'200k',
		'-analyzeduration',
		'500000',
		'-i',
		'pipe:0',
	];
	// `fps` comes first: whatever the camera sends above 25 frames a second is dropped before the (expensive) scaling,
	// and a gap in the timestamps is not filled with copies any faster than `-re` lets time pass. A frame larger than
	// the 1280x720 a webcam sends is scaled down right after decoding; the container's memory limit bounds the decode.
	const filter = `fps=${fps},scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`;
	// `-t` is a backstop beside the gateway's own timer: whatever the input claims, ffmpeg stops after this many seconds.
	return [...input, '-vf', filter, '-threads', '2', '-t', String(maxSeconds), ...encodeArgs('360p')];
}

interface UploadLimits {
	/** Average bytes per second over a five second window. More closes the upload with 1008. */
	maxBytesPerSecond: number;
	/** No first bytes (twelve are needed to tell the container) after this long closes the upload. */
	firstBytesMs: number;
	/** More fragments than this per second, averaged over five seconds, closes the upload with 1008: faster than real time. */
	maxFragmentsPerSecond: number;
	/** An upload older than this is closed with 1008; the patient's client reconnects. */
	maxSeconds: number;
	/** No first fragment after this long closes the upload: ffmpeg blocks on truncated input and never exits. */
	firstFragmentMs: number;
	/** No fragment for this long after the first closes the upload. */
	stallMs: number;
}

/** What the gateway may do to a running upload from outside: end it (a replacement, the end of the consultation). */
export interface UploadHandle {
	close(code: number, reason: string): void;
}

export interface UploadOptions {
	socket: WebSocket;
	stream: LiveStream;
	spawnTranscoder: SpawnTranscoder;
	limits: UploadLimits;
	logger: Logger;
	/** False once a newer upload replaced this one: its late bytes must not reach the Stream. */
	isCurrent: () => boolean;
	/** How long a close may wait for the client's close frame before the socket is terminated. */
	closeGraceMs: number;
	/** Runs once when this side starts to close the upload: the slot it held is free from then on. */
	onClosing: () => void;
	/** Resolves when the transcoder of this upload is gone. The gateway waits for these on shutdown. */
	onTranscoder: (exited: Promise<void>) => void;
}

/**
 * Serves one upload connection until its socket closes. It sniffs the container from the first bytes, starts one
 * transcoder, and publishes what the transcoder writes to the consultation's Stream. Every failure closes the socket
 * with a fixed reason, and a closed socket always stops the transcoder: nothing outlives the connection.
 */
export function serveUpload({
	socket,
	stream,
	spawnTranscoder,
	limits,
	logger,
	isCurrent,
	closeGraceMs,
	onClosing,
	onTranscoder,
}: UploadOptions): UploadHandle {
	const splitter = new Fmp4Splitter();
	let head = Buffer.alloc(0);
	let transcoder: Transcoder | undefined;
	let published = false;
	const attachedAt = performance.now();
	let lastOutputAt = attachedAt;
	let windowStart = attachedAt;
	let windowBytes = 0;
	let fragmentWindowStart = attachedAt;
	let windowFragments = 0;
	let ended = false;

	// Closing is not waiting for the peer. A client that stops reading (or a dead network) never answers a close frame,
	// and ws then holds the socket for 30 s, so the transcoder and the upload slot go now and the socket is cut after
	// a short grace period.
	let closing = false;
	const close = (code: number, reason: string) => {
		if (socket.readyState !== WebSocket.OPEN) return;
		if (!closing) {
			closing = true;
			ended = true;
			transcoder?.stop();
			onClosing();
			const cutOff = setTimeout(() => socket.terminate(), closeGraceMs);
			cutOff.unref();
			socket.once('close', () => clearTimeout(cutOff));
		}
		socket.close(code, reason);
	};

	// Without a first fragment ffmpeg may wait for more input forever, so silence is measured here, not trusted to it.
	const watchdogMs = Math.min(
		WATCHDOG_MS,
		Math.max(10, Math.floor(Math.min(limits.firstBytesMs, limits.firstFragmentMs, limits.stallMs) / 2)),
	);
	const watchdog = setInterval(() => {
		if (!transcoder) {
			// A socket that connects and sends nothing, or a byte now and then, holds an upload slot and displaces the real one.
			if (performance.now() - attachedAt > limits.firstBytesMs) {
				logger.warn({ bytes: head.length }, 'upload sent no media');
				close(CLOSE_POLICY_VIOLATION, 'no data');
			}
			return;
		}
		const silentFor = performance.now() - lastOutputAt;
		if (silentFor > (published ? limits.stallMs : limits.firstFragmentMs)) {
			logger.warn({ published, silentForMs: Math.round(silentFor) }, 'upload produced no media');
			close(CLOSE_INTERNAL_ERROR, published ? 'upload stalled' : 'no media');
		}
	}, watchdogMs);
	watchdog.unref();
	const lifetime = setTimeout(() => {
		logger.info({ maxSeconds: limits.maxSeconds }, 'upload reached its time limit');
		close(CLOSE_POLICY_VIOLATION, 'duration limit');
	}, limits.maxSeconds * 1000);
	lifetime.unref();

	/** Output faster than real time: one fragment is one second of video, so more than a few a second is a fast input. */
	const overFragmentRate = (): boolean => {
		const now = performance.now();
		if (now - fragmentWindowStart >= BITRATE_WINDOW_MS) {
			fragmentWindowStart = now;
			windowFragments = 0;
		}
		windowFragments += 1;
		return windowFragments > limits.maxFragmentsPerSecond * (BITRATE_WINDOW_MS / 1000);
	};

	const start = (container: UploadContainer) => {
		const child = spawnTranscoder(container);
		transcoder = child;
		lastOutputAt = performance.now();
		onTranscoder(child.exited);
		child.stdout.on('data', (chunk: Buffer) => {
			if (ended || !isCurrent()) return;
			try {
				for (const segment of splitter.push(chunk)) {
					lastOutputAt = performance.now();
					if (segment.kind === 'init') stream.publishInit(segment);
					else {
						published = true;
						if (overFragmentRate()) {
							logger.warn({ windowFragments }, 'upload produced fragments faster than real time');
							close(CLOSE_POLICY_VIOLATION, 'too fast');
							return;
						}
						stream.publishFragment(segment.bytes);
					}
				}
			} catch (error) {
				if (!(error instanceof Fmp4FormatError)) throw error;
				logger.warn({ reason: error.message }, 'transcoder wrote invalid media');
				close(CLOSE_INTERNAL_ERROR, 'transcoder failed');
			}
		});
		child.stdin?.on('drain', () => socket.resume());
		void child.exited.then(() => {
			// The input ended the transcoder (a truncated or foreign recording) or the transcoder failed on its own.
			close(published ? CLOSE_INTERNAL_ERROR : CLOSE_INVALID_DATA, published ? 'transcoder stopped' : 'invalid media');
		});
	};

	const overBitrate = (bytes: number): boolean => {
		const now = performance.now();
		if (now - windowStart >= BITRATE_WINDOW_MS) {
			windowStart = now;
			windowBytes = 0;
		}
		windowBytes += bytes;
		return windowBytes > limits.maxBytesPerSecond * (BITRATE_WINDOW_MS / 1000);
	};

	socket.on('message', (data, isBinary) => {
		// Closing: whatever still arrives is dropped, and no transcoder starts for it.
		if (closing) return;
		if (!isBinary || !Buffer.isBuffer(data)) return close(CLOSE_UNSUPPORTED_DATA, 'binary media only');
		if (overBitrate(data.length)) {
			logger.warn({ windowBytes }, 'upload exceeded the bitrate limit');
			return close(CLOSE_POLICY_VIOLATION, 'bitrate limit');
		}
		let bytes = data;
		if (!transcoder) {
			head = Buffer.concat([head, data]);
			// Enough to decide? Until then nothing is started, so a flood of tiny messages costs a buffer of 12 bytes.
			if (head.length < SNIFF_BYTES) return;
			const container = containerOf(head);
			if (!container) return close(CLOSE_UNSUPPORTED_DATA, 'unsupported container');
			start(container);
			bytes = head;
			head = Buffer.alloc(0);
		}
		// Backpressure: while ffmpeg's input is full the socket stops reading, so the browser's TCP send buffer fills
		// instead of this process's memory.
		if (transcoder!.stdin?.write(bytes) === false) socket.pause();
	});

	socket.on('close', () => {
		ended = true;
		clearInterval(watchdog);
		clearTimeout(lifetime);
		transcoder?.stop();
	});

	return { close };
}
