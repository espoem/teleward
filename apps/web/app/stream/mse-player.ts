import { mimeTypeOf, type AvcCodec } from '@teleward/media-protocol';
import { isQuotaExceeded, MAX_QUEUED_FRAGMENTS, quotaReliefEnd, trimEnd } from './buffer-window';

/**
 * What the player tells the saga. `unsupported` means the browser cannot decode the Stream's codec; `failed` means
 * the buffer cannot take more video (the session should restart at the live edge).
 */
export type PlayerEvent = 'playing' | 'waiting' | 'unsupported' | 'failed';

export interface Player {
	/** Starts a new timeline for `codec`: a new MediaSource, empty buffers. The next appended bytes are its init segment. */
	reset(codec: AvcCodec): void;
	append(bytes: Uint8Array): void;
	/** Calls `listener` for each event until the returned function is called. */
	subscribe(listener: (event: PlayerEvent) => void): () => void;
	destroy(): void;
}

export type CreatePlayer = (video: HTMLVideoElement) => Player;

/** Playback more than this far behind the newest buffered frame jumps forward to `LIVE_LAG_SECONDS` behind it. */
const MAX_LAG_SECONDS = 3;
const LIVE_LAG_SECONDS = 1;

// Safari only offers MSE on iPhone as ManagedMediaSource; elsewhere the standard MediaSource is used.
const sourceConstructor = (): typeof MediaSource =>
	(window as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource ?? window.MediaSource;

/** One MediaSource pipeline for one timeline. Appends are queued and run one at a time, on `updateend`. */
function startPipeline(video: HTMLVideoElement, codec: AvcCodec, emit: (event: PlayerEvent) => void) {
	const Source = sourceConstructor();
	const mime = mimeTypeOf(codec);
	if (!Source.isTypeSupported(mime)) {
		emit('unsupported');
		return { append() {}, destroy() {} };
	}
	const source = new Source();
	const url = URL.createObjectURL(source);
	const queue: Uint8Array[] = [];
	let buffer: SourceBuffer | undefined;
	let started = false;

	const bufferedRange = () =>
		buffer && buffer.buffered.length > 0
			? { start: buffer.buffered.start(0), end: buffer.buffered.end(buffer.buffered.length - 1) }
			: undefined;

	function keepNearLive(): void {
		const range = bufferedRange();
		if (!range) return;
		if (!started) {
			// A late joiner's first GOP starts at the Stream's running time, not at 0: move the playhead to it.
			started = true;
			video.currentTime = range.start;
			void video.play().catch(() => emit('waiting'));
		} else if (range.end - video.currentTime > MAX_LAG_SECONDS) {
			video.currentTime = range.end - LIVE_LAG_SECONDS;
		}
	}

	/** Stops the pipeline after a failure the caller must hear about: a listener cannot throw into the saga. */
	function fail(): void {
		queue.length = 0;
		emit('failed');
	}

	function pump(): void {
		if (!buffer || buffer.updating || source.readyState !== 'open') return;
		const range = bufferedRange();
		const trim = trimEnd(range, video.currentTime);
		if (range && trim !== undefined) {
			buffer.remove(range.start, trim);
			return;
		}
		const next = queue.shift();
		if (!next) return;
		try {
			buffer.appendBuffer(next as Uint8Array<ArrayBuffer>);
		} catch (error) {
			if (!isQuotaExceeded(error)) return fail();
			// A full buffer is not fatal while played video can go: drop it, then retry the same bytes.
			const relief = quotaReliefEnd(range, video.currentTime);
			if (!range || relief === undefined) return fail();
			queue.unshift(next);
			buffer.remove(range.start, relief);
		}
	}

	source.addEventListener(
		'sourceopen',
		() => {
			buffer = source.addSourceBuffer(mime);
			buffer.addEventListener('updateend', () => {
				keepNearLive();
				pump();
			});
			pump();
		},
		{ once: true },
	);
	// Without this, WebKit never fires sourceopen on a ManagedMediaSource.
	video.disableRemotePlayback = true;
	video.src = url;

	return {
		append(bytes: Uint8Array) {
			queue.push(bytes);
			// Appends that cannot run (a closed MediaSource, a stuck buffer) must not pile up without bound.
			if (queue.length > MAX_QUEUED_FRAGMENTS) return fail();
			pump();
		},
		destroy() {
			queue.length = 0;
			video.removeAttribute('src');
			video.load();
			URL.revokeObjectURL(url);
		},
	};
}

/** The MSE player for one `<video>`: it plays the live Stream and reports when it plays and when it stalls. */
export const createMsePlayer: CreatePlayer = (video) => {
	const listeners = new Set<(event: PlayerEvent) => void>();
	const emit = (event: PlayerEvent) => {
		for (const listener of listeners) listener(event);
	};
	const onPlaying = () => emit('playing');
	const onWaiting = () => emit('waiting');
	video.addEventListener('playing', onPlaying);
	video.addEventListener('waiting', onWaiting);
	video.addEventListener('stalled', onWaiting);
	let pipeline: ReturnType<typeof startPipeline> | undefined;

	return {
		reset(codec) {
			pipeline?.destroy();
			pipeline = startPipeline(video, codec, emit);
		},
		append(bytes) {
			pipeline?.append(bytes);
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		destroy() {
			pipeline?.destroy();
			pipeline = undefined;
			video.removeEventListener('playing', onPlaying);
			video.removeEventListener('waiting', onWaiting);
			video.removeEventListener('stalled', onWaiting);
			listeners.clear();
		},
	};
};
