/**
 * The rules that keep a live SourceBuffer bounded. A live Stream never ends, so without trimming every tile would
 * grow until the browser raises QuotaExceededError. These are pure functions of the buffered range and the playhead,
 * so Vitest proves them; the player only applies their answers to `SourceBuffer.remove`.
 */

export interface BufferedRange {
	start: number;
	end: number;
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
export function trimEnd(range: BufferedRange | undefined, currentTime: number): number | undefined {
	if (!range || currentTime - range.start <= MAX_BEHIND_SECONDS) return undefined;
	const end = currentTime - KEEP_BEHIND_SECONDS;
	return end > range.start ? end : undefined;
}

/**
 * The end of the span to drop so a rejected append can be retried, or `undefined` when nothing behind the playhead
 * can go. The caller then restarts the session at the live edge instead of looping on a full buffer.
 */
export function quotaReliefEnd(range: BufferedRange | undefined, currentTime: number): number | undefined {
	if (!range) return undefined;
	const end = currentTime - QUOTA_KEEP_BEHIND_SECONDS;
	return end > range.start ? end : undefined;
}

/** Whether `error` is the browser saying the SourceBuffer is full. */
export const isQuotaExceeded = (error: unknown): boolean =>
	error instanceof DOMException && error.name === 'QuotaExceededError';
