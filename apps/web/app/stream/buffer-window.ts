/**
 * The rules that keep a live SourceBuffer bounded. A live Stream never ends, so without trimming every tile would
 * grow until the browser raises QuotaExceededError. These are pure functions of the buffered range and the playhead,
 * so Vitest proves them; the player only applies their answers to `SourceBuffer.remove`.
 */

export interface Span {
	start: number;
	end: number;
}

/** The part of `TimeRanges` the rules read, so tests need no browser. */
export interface TimeRangesLike {
	readonly length: number;
	start(index: number): number;
	end(index: number): number;
}

/** The outer bounds of the buffered video, or `undefined` when nothing is buffered. Gaps inside are ignored. */
export function rangeOf(ranges: TimeRangesLike): Span | undefined {
	if (ranges.length === 0) return undefined;
	return { start: ranges.start(0), end: ranges.end(ranges.length - 1) };
}

/**
 * Seconds of buffered video before `time`: the sum over the ranges, so a gap is not counted as video. With
 * ranges `[0,2]` and `[20,26]` and `time` 8, the outer bounds would claim 8 s behind the playhead; there are 2.
 */
export function bufferedBefore(ranges: TimeRangesLike, time: number): number {
	let seconds = 0;
	for (let index = 0; index < ranges.length; index += 1) {
		seconds += Math.max(0, Math.min(ranges.end(index), time) - ranges.start(index));
	}
	return seconds;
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
 * Where `SourceBuffer.remove(start, end)` should end to keep the played part bounded, or `undefined` when the buffer
 * is within bounds. The bound counts buffered seconds, not the distance from the first range to the playhead, so a
 * gap does not trigger a trim. `remove` throws a TypeError when `end <= start`, so an empty span is never returned.
 */
export function trimEnd(ranges: TimeRangesLike, currentTime: number): number | undefined {
	const range = rangeOf(ranges);
	if (!range || bufferedBefore(ranges, currentTime) <= MAX_BEHIND_SECONDS) return undefined;
	const end = currentTime - KEEP_BEHIND_SECONDS;
	return end > range.start ? end : undefined;
}

/**
 * The end of the span to drop so a rejected append can be retried, or `undefined` when no video behind the playhead
 * can go. The caller then restarts the session at the live edge instead of looping on a full buffer.
 */
export function quotaReliefEnd(ranges: TimeRangesLike, currentTime: number): number | undefined {
	const end = currentTime - QUOTA_KEEP_BEHIND_SECONDS;
	return bufferedBefore(ranges, end) > 0 ? end : undefined;
}

/** Whether `error` is the browser saying the SourceBuffer is full. */
export const isQuotaExceeded = (error: unknown): boolean =>
	error instanceof DOMException && error.name === 'QuotaExceededError';
