import { mimeTypeOf, type AvcCodec } from '@teleward/media-protocol';

/** What the player tells the saga. `unsupported` means the browser cannot decode the Stream's codec. */
export type PlayerEvent = 'playing' | 'waiting' | 'unsupported';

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
/** Buffer kept behind the playhead is trimmed once it exceeds the first value, down to the second. */
const MAX_BEHIND_SECONDS = 6;
const KEEP_BEHIND_SECONDS = 3;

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

	function pump(): void {
		if (!buffer || buffer.updating || source.readyState !== 'open') return;
		const range = bufferedRange();
		if (range && video.currentTime - range.start > MAX_BEHIND_SECONDS) {
			buffer.remove(range.start, video.currentTime - KEEP_BEHIND_SECONDS);
			return;
		}
		const next = queue.shift();
		if (!next) return;
		try {
			buffer.appendBuffer(next as Uint8Array<ArrayBuffer>);
		} catch (error) {
			// A full buffer is not fatal: drop what was played, then retry the same bytes.
			if (!(error instanceof DOMException && error.name === 'QuotaExceededError') || !range) throw error;
			queue.unshift(next);
			buffer.remove(range.start, Math.max(range.start, video.currentTime - 1));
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
