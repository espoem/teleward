/**
 * The rules that keep a live SourceBuffer bounded. A live Stream never ends, so without trimming every tile would
 * grow until the browser raises QuotaExceededError. These are pure functions of the buffered range and the playhead,
 * so Vitest proves them; the player only applies their answers to `SourceBuffer.remove`.
 */

export interface Span {
	start: number;
	end: number;
}

export interface BufferedRange extends Span {
	/** Seconds actually buffered: the sum of the ranges, which is less than `end - start` when there are gaps. */
	seconds: number;
}

/** The part of `TimeRanges` the rules read, so tests need no browser. */
export interface TimeRangesLike {
	readonly length: number;
	start(index: number): number;
	end(index: number): number;
}

/**
 * The buffered video as one range. `start` and `end` are the outer bounds (what trimming and `remove` are measured
 * against) and `seconds` is the real amount held: with discontinuous ranges `end - start` would overstate it.
 */
export function rangeOf(ranges: TimeRangesLike): BufferedRange | undefined {
	if (ranges.length === 0) return undefined;
	let seconds = 0;
	for (let index = 0; index < ranges.length; index += 1) seconds += ranges.end(index) - ranges.start(index);
	return { start: ranges.start(0), end: ranges.end(ranges.length - 1), seconds };
}

/**
 * `[start, end]` clamped to what is buffered, or `undefined` when nothing is left. `SourceBuffer.remove` throws a
 * TypeError for an empty or reversed span and an InvalidStateError while the buffer is updating.
 */
export function removableSpan(ranges: TimeRangesLike, start: number, end: number): Span | undefined {
	const buffered = rangeOf(ranges);
	if (!buffered || Number.isNaN(start) || Number.isNaN(end)) return undefined;
	const from = Math.max(start, buffered.start);
	const to = Math.min(end, buffered.end);
	return to > from ? { start: from, end: to } : undefined;
}

/** Played video is trimmed once more than this much sits behind the playhead... */
export const MAX_BEHIND_SECONDS = 6;
/** ...down to this much. At one GOP a second, that is about three fragments kept behind the playhead. */
export const KEEP_BEHIND_SECONDS = 3;
/** After a QuotaExceededError, everything behind the playhead goes except this much. */
export const QUOTA_KEEP_BEHIND_SECONDS = 0.5;
/** Fragments waiting to be appended. A longer queue means the buffer cannot take them: the session restarts. */
export const MAX_QUEUED_FRAGMENTS = 8;

/**
 * Where `SourceBuffer.remove(range.start, end)` should end to keep the played part bounded, or `undefined` when the
 * buffer is within bounds. `remove` throws a TypeError when `end <= start`, so an empty span is never returned.
 */
export function trimEnd(range: Span | undefined, currentTime: number): number | undefined {
	if (!range || currentTime - range.start <= MAX_BEHIND_SECONDS) return undefined;
	const end = currentTime - KEEP_BEHIND_SECONDS;
	return end > range.start ? end : undefined;
}

/**
 * The end of the span to drop so a rejected append can be retried, or `undefined` when nothing behind the playhead
 * can go. The caller then restarts the session at the live edge instead of looping on a full buffer.
 */
export function quotaReliefEnd(range: Span | undefined, currentTime: number): number | undefined {
	if (!range) return undefined;
	const end = currentTime - QUOTA_KEEP_BEHIND_SECONDS;
	return end > range.start ? end : undefined;
}

/** Whether `error` is the browser saying the SourceBuffer is full. */
export const isQuotaExceeded = (error: unknown): boolean =>
	error instanceof DOMException && error.name === 'QuotaExceededError';
