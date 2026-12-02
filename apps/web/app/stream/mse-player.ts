import { mimeTypeOf, type AvcCodec } from '@teleward/media-protocol';
import { createBufferPump } from './buffer-pump';
import { rangeOf } from './buffer-window';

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
/** Fragments that may wait for `sourceopen`; more means the MediaSource never opened. */
const MAX_EARLY_FRAGMENTS = 8;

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
	let pump: ReturnType<typeof createBufferPump> | undefined;
	let started = false;
	// Listeners on this pipeline's SourceBuffer end with it: a late `error` or `updateend` from a buffer that `reset` left
	// behind must not fail or seek the pipeline that replaced it.
	const lifetime = new AbortController();

	function keepNearLive(buffer: SourceBuffer): void {
		const range = rangeOf(buffer.buffered);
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

	// Fragments that arrive before `sourceopen` wait here and move to the pump once the SourceBuffer exists.
	const early: Uint8Array[] = [];

	source.addEventListener(
		'sourceopen',
		() => {
			const buffer = source.addSourceBuffer(mime);
			const created = createBufferPump({
				buffer,
				isOpen: () => source.readyState === 'open',
				currentTime: () => video.currentTime,
				onFailed: () => emit('failed'),
			});
			pump = created;
			buffer.addEventListener(
				'updateend',
				() => {
					keepNearLive(buffer);
					created.pump();
				},
				{ signal: lifetime.signal },
			);
			// A SourceBuffer error (a decode error, a failed removal) ends the session instead of stalling it.
			buffer.addEventListener('error', created.fail, { signal: lifetime.signal });
			for (const bytes of early.splice(0)) created.push(bytes as Uint8Array<ArrayBuffer>);
			created.pump();
		},
		{ once: true },
	);
	// Without this, WebKit never fires sourceopen on a ManagedMediaSource.
	video.disableRemotePlayback = true;
	video.src = url;

	return {
		append(bytes: Uint8Array) {
			if (pump) pump.push(bytes as Uint8Array<ArrayBuffer>);
			else if (early.push(bytes) > MAX_EARLY_FRAGMENTS) emit('failed');
		},
		destroy() {
			lifetime.abort();
			pump?.dispose();
			early.length = 0;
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
