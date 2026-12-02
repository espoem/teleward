import {
	isQuotaExceeded,
	MAX_QUEUED_FRAGMENTS,
	quotaReliefEnd,
	rangeOf,
	removableSpan,
	trimEnd,
	type TimeRangesLike,
} from './buffer-window';

/** The part of a SourceBuffer the pump uses, so a fake can stand in for it in Vitest (Node has no MSE). */
export interface SourceBufferLike {
	readonly updating: boolean;
	readonly buffered: TimeRangesLike;
	appendBuffer(bytes: Uint8Array<ArrayBuffer>): void;
	remove(start: number, end: number): void;
}

export interface BufferPumpOptions {
	buffer: SourceBufferLike;
	/** False while the MediaSource is closed or ended: nothing can be appended or removed then. */
	isOpen: () => boolean;
	currentTime: () => number;
	/** Called once when the buffer cannot take more video; the session should restart at the live edge. */
	onFailed: () => void;
	/** How long to wait before trying a failed removal again, in milliseconds. */
	retryDelayMs?: number;
}

/** Removals that threw in a row before the pump gives up and asks for a restart. */
export const MAX_REMOVE_FAILURES = 3;
const DEFAULT_RETRY_MS = 250;

/**
 * Appends queued fragments to one SourceBuffer, one at a time, and keeps what is played behind the playhead bounded.
 * Every `remove` is clamped to what is buffered and to a non-empty span, runs only while the buffer is idle, and a
 * throw from it schedules a retry instead of stalling the pump: a failed `remove` never fires `updateend`, so
 * without the retry nothing would call `pump` again.
 */
export function createBufferPump({
	buffer,
	isOpen,
	currentTime,
	onFailed,
	retryDelayMs = DEFAULT_RETRY_MS,
}: BufferPumpOptions) {
	const queue: Uint8Array<ArrayBuffer>[] = [];
	let removeFailures = 0;
	let retry: ReturnType<typeof setTimeout> | undefined;
	let failed = false;
	let disposed = false;

	function fail(): void {
		if (failed || disposed) return;
		failed = true;
		clearTimeout(retry);
		queue.length = 0;
		onFailed();
	}

	/** Returns true when a removal started, so the caller waits for `updateend` before it appends. */
	function remove(start: number, end: number): boolean {
		const span = removableSpan(buffer.buffered, start, end);
		if (!span || buffer.updating) return false;
		try {
			buffer.remove(span.start, span.end);
			removeFailures = 0;
			return true;
		} catch {
			removeFailures += 1;
			if (removeFailures >= MAX_REMOVE_FAILURES) fail();
			else {
				clearTimeout(retry);
				retry = setTimeout(pump, retryDelayMs);
			}
			return true;
		}
	}

	function pump(): void {
		if (failed || disposed || buffer.updating || !isOpen()) return;
		const range = rangeOf(buffer.buffered);
		const trim = trimEnd(buffer.buffered, currentTime());
		if (range && trim !== undefined && remove(range.start, trim)) return;
		const next = queue.shift();
		if (!next) return;
		try {
			buffer.appendBuffer(next);
		} catch (error) {
			if (!isQuotaExceeded(error)) return fail();
			// A full buffer is not fatal while played video can go: drop it, then retry the same bytes.
			const relief = quotaReliefEnd(buffer.buffered, currentTime());
			queue.unshift(next);
			if (!range || relief === undefined || !remove(range.start, relief)) fail();
		}
	}

	return {
		push(bytes: Uint8Array<ArrayBuffer>): void {
			if (failed || disposed) return;
			queue.push(bytes);
			// Appends that cannot run (a closed MediaSource, a stuck buffer) must not pile up without bound.
			if (queue.length > MAX_QUEUED_FRAGMENTS) return fail();
			pump();
		},
		pump,
		fail,
		/** Ends the pump for good: the pipeline it served is gone, so late buffer events must change nothing. */
		dispose(): void {
			disposed = true;
			clearTimeout(retry);
			queue.length = 0;
		},
		get queued(): number {
			return queue.length;
		},
	};
}
