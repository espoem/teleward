import { describe, expect, it } from 'vitest';
import {
	isQuotaExceeded,
	KEEP_BEHIND_SECONDS,
	MAX_BEHIND_SECONDS,
	QUOTA_KEEP_BEHIND_SECONDS,
	quotaReliefEnd,
	rangeOf,
	removableSpan,
	trimEnd,
	type TimeRangesLike,
} from './buffer-window';

describe('trimEnd', () => {
	it('leaves a buffer alone while the played part is within its bound', () => {
		expect(trimEnd(undefined, 10)).toBeUndefined();
		expect(trimEnd({ start: 100, end: 106 }, 100)).toBeUndefined();
		expect(trimEnd({ start: 100, end: 110 }, 100 + MAX_BEHIND_SECONDS)).toBeUndefined();
	});

	it('trims down to the keep window once the played part passes the bound', () => {
		const current = 100 + MAX_BEHIND_SECONDS + 0.5;
		expect(trimEnd({ start: 100, end: 120 }, current)).toBe(current - KEEP_BEHIND_SECONDS);
	});

	it('never asks to remove an empty or reversed span, which SourceBuffer.remove rejects with a TypeError', () => {
		const spans: { start: number; end: number }[] = [];
		for (const start of [0, 3, 6.4, 100]) {
			for (const current of [0, 1, 3, 9, 9.4, 50, 200]) {
				const end = trimEnd({ start, end: start + 30 }, current);
				if (end !== undefined) spans.push({ start, end });
			}
		}
		expect(spans.length).toBeGreaterThan(0);
		expect(spans.filter((span) => span.end <= span.start)).toEqual([]);
	});

	it('keeps a long run bounded: simulated playback never holds more than the bound behind the playhead', () => {
		// One GOP a second for ten minutes, trimming whenever the rule says so.
		let range = { start: 0, end: 1 };
		let currentTime = 0;
		let widest = 0;
		for (let second = 1; second <= 600; second += 1) {
			range = { ...range, end: second };
			currentTime = Math.max(0, second - 1);
			const end = trimEnd(range, currentTime);
			if (end !== undefined) range = { ...range, start: end };
			widest = Math.max(widest, range.end - range.start);
		}
		expect(widest).toBeLessThanOrEqual(MAX_BEHIND_SECONDS + 2);
	});
});

describe('quotaReliefEnd', () => {
	it('frees everything behind the playhead except a small margin', () => {
		expect(quotaReliefEnd({ start: 10, end: 30 }, 20)).toBe(20 - QUOTA_KEEP_BEHIND_SECONDS);
	});

	it('says nothing can go when the playhead is at the start of the buffer, so the caller restarts', () => {
		expect(quotaReliefEnd({ start: 20, end: 30 }, 20)).toBeUndefined();
		expect(quotaReliefEnd({ start: 20, end: 30 }, 20.4)).toBeUndefined();
		expect(quotaReliefEnd(undefined, 20)).toBeUndefined();
	});
});

describe('isQuotaExceeded', () => {
	it('recognises only the browser quota error', () => {
		expect(isQuotaExceeded(new DOMException('full', 'QuotaExceededError'))).toBe(true);
		expect(isQuotaExceeded(new DOMException('gone', 'InvalidStateError'))).toBe(false);
		expect(isQuotaExceeded(new Error('QuotaExceededError'))).toBe(false);
		expect(isQuotaExceeded(undefined)).toBe(false);
	});
});

const ranges = (...spans: [number, number][]): TimeRangesLike => ({
	length: spans.length,
	start: (index) => spans[index]![0],
	end: (index) => spans[index]![1],
});

describe('rangeOf', () => {
	it('is undefined for an empty buffer', () => {
		expect(rangeOf(ranges())).toBeUndefined();
	});

	it('reports the outer bounds and the seconds actually buffered, so a gap is not counted as video', () => {
		expect(rangeOf(ranges([10, 14]))).toEqual({ start: 10, end: 14, seconds: 4 });
		expect(rangeOf(ranges([10, 12], [20, 23]))).toEqual({ start: 10, end: 23, seconds: 5 });
	});
});

describe('removableSpan', () => {
	it('clamps both ends to the buffered bounds', () => {
		expect(removableSpan(ranges([10, 20]), 0, 15)).toEqual({ start: 10, end: 15 });
		expect(removableSpan(ranges([10, 20]), 12, 99)).toEqual({ start: 12, end: 20 });
		expect(removableSpan(ranges([10, 20]), 0, 99)).toEqual({ start: 10, end: 20 });
	});

	it.each([
		['entirely before the buffer', 0, 5],
		['entirely after the buffer', 30, 40],
		['reversed', 15, 12],
		['empty', 15, 15],
		['NaN start', Number.NaN, 15],
		['NaN end', 12, Number.NaN],
	])('gives nothing for a span that is %s', (_name, start, end) => {
		expect(removableSpan(ranges([10, 20]), start, end)).toBeUndefined();
	});

	it('gives nothing for an empty buffer', () => {
		expect(removableSpan(ranges(), 0, 10)).toBeUndefined();
	});
});
