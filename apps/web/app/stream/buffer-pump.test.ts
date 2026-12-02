import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBufferPump, MAX_REMOVE_FAILURES, type SourceBufferLike } from './buffer-pump';
import { MAX_QUEUED_FRAGMENTS, type TimeRangesLike } from './buffer-window';

// A SourceBuffer stand-in that enforces the spec's rules: `remove` throws a TypeError for an empty or reversed span
// and an InvalidStateError while updating, and `appendBuffer` throws while updating. Node has no MSE; Playwright
// covers the real one.
class FakeSourceBuffer implements SourceBufferLike {
	updating = false;
	ranges: [number, number][] = [];
	appended: number[] = [];
	removed: [number, number][] = [];
	/** Throws QuotaExceededError on the next append, then clears itself. */
	quotaOnce = false;
	appendError: Error | undefined;
	removeError: Error | undefined;

	get buffered(): TimeRangesLike {
		const ranges = this.ranges;
		return { length: ranges.length, start: (index) => ranges[index]![0], end: (index) => ranges[index]![1] };
	}
	appendBuffer(bytes: Uint8Array<ArrayBuffer>): void {
		if (this.updating) throw new DOMException('updating', 'InvalidStateError');
		if (this.appendError) throw this.appendError;
		if (this.quotaOnce) {
			this.quotaOnce = false;
			throw new DOMException('full', 'QuotaExceededError');
		}
		this.appended.push(bytes.length);
	}
	remove(start: number, end: number): void {
		if (this.updating) throw new DOMException('updating', 'InvalidStateError');
		if (!(end > start) || start < 0) throw new TypeError('bad range');
		if (this.removeError) throw this.removeError;
		this.removed.push([start, end]);
		this.updating = true;
	}
	finish(): void {
		this.updating = false;
	}
}

const bytes = (length: number) => new Uint8Array(new ArrayBuffer(length));

let buffer: FakeSourceBuffer;
let currentTime: number;
let failed: number;
let open: boolean;
const make = () =>
	createBufferPump({
		buffer,
		isOpen: () => open,
		currentTime: () => currentTime,
		onFailed: () => (failed += 1),
		retryDelayMs: 10,
	});

beforeEach(() => {
	buffer = new FakeSourceBuffer();
	currentTime = 0;
	failed = 0;
	open = true;
	vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('the buffer pump', () => {
	it('appends one fragment at a time and waits for the buffer to finish', () => {
		const pump = make();
		pump.push(bytes(10));
		buffer.updating = true;
		pump.push(bytes(20));
		expect(buffer.appended).toEqual([10]);
		buffer.finish();
		pump.pump();
		expect(buffer.appended).toEqual([10, 20]);
	});

	it('does nothing while the MediaSource is not open', () => {
		open = false;
		const pump = make();
		pump.push(bytes(10));
		expect(buffer.appended).toEqual([]);
		open = true;
		pump.pump();
		expect(buffer.appended).toEqual([10]);
	});

	it('trims played video once more than 6 s sit behind the playhead, and only inside the buffered range', () => {
		buffer.ranges = [[100, 120]];
		currentTime = 108;
		const pump = make();
		pump.push(bytes(10));
		expect(buffer.removed).toEqual([[100, 105]]);
		expect(buffer.appended).toEqual([]);
		buffer.ranges = [[105, 120]];
		buffer.finish();
		pump.pump();
		expect(buffer.appended).toEqual([10]);
	});

	it('clamps a removal that reaches past the buffered end, instead of throwing', () => {
		// The playhead jumped far ahead of what is buffered: the trim target is beyond `buffered.end`.
		buffer.ranges = [[100, 110]];
		currentTime = 200;
		const pump = make();
		pump.push(bytes(10));
		expect(buffer.removed).toEqual([[100, 110]]);
		expect(failed).toBe(0);
	});

	it('does not remove anything when the span would be empty, and appends instead', () => {
		buffer.ranges = [[100, 110]];
		currentTime = 50;
		const pump = make();
		pump.push(bytes(10));
		expect(buffer.removed).toEqual([]);
		expect(buffer.appended).toEqual([10]);
	});

	it('never calls remove while the buffer is updating', () => {
		buffer.ranges = [[100, 120]];
		currentTime = 112;
		buffer.updating = true;
		const pump = make();
		pump.push(bytes(10));
		pump.pump();
		expect(buffer.removed).toEqual([]);
		buffer.finish();
		pump.pump();
		expect(buffer.removed).toHaveLength(1);
	});

	it('retries a removal that threw, without failing the session and without stalling the pump', () => {
		buffer.ranges = [[100, 120]];
		currentTime = 112;
		buffer.removeError = new DOMException('detached', 'InvalidStateError');
		const pump = make();
		pump.push(bytes(10));
		expect(buffer.removed).toEqual([]);
		expect(failed).toBe(0);
		// The browser never fired `updateend` (nothing started), so only the retry timer can drive the pump again.
		buffer.removeError = undefined;
		vi.advanceTimersByTime(10);
		expect(buffer.removed).toEqual([[100, 109]]);
		buffer.ranges = [[109, 120]];
		buffer.finish();
		pump.pump();
		expect(buffer.appended).toEqual([10]);
		expect(failed).toBe(0);
	});

	it('asks for a restart once removals keep failing', () => {
		buffer.ranges = [[100, 120]];
		currentTime = 112;
		buffer.removeError = new DOMException('detached', 'InvalidStateError');
		const pump = make();
		pump.push(bytes(10));
		for (let attempt = 1; attempt < MAX_REMOVE_FAILURES; attempt += 1) vi.advanceTimersByTime(10);
		expect(failed).toBe(1);
		vi.advanceTimersByTime(100);
		expect(failed).toBe(1);
	});

	it('answers QuotaExceededError by freeing played video and appending the same bytes again', () => {
		buffer.ranges = [[100, 104]];
		currentTime = 103;
		buffer.quotaOnce = true;
		const pump = make();
		pump.push(bytes(33));
		expect(buffer.removed).toEqual([[100, 102.5]]);
		expect(failed).toBe(0);
		buffer.finish();
		pump.pump();
		expect(buffer.appended).toEqual([33]);
	});

	it('asks for a restart when a full buffer has nothing behind the playhead to free', () => {
		buffer.ranges = [[100, 104]];
		currentTime = 100;
		buffer.quotaOnce = true;
		const pump = make();
		pump.push(bytes(33));
		expect(failed).toBe(1);
		expect(buffer.removed).toEqual([]);
	});

	it('asks for a restart on any other append error', () => {
		buffer.appendError = new DOMException('removed', 'InvalidStateError');
		const pump = make();
		pump.push(bytes(10));
		expect(failed).toBe(1);
	});

	it('asks for a restart, once, when more fragments wait than the queue allows', () => {
		buffer.updating = true;
		const pump = make();
		for (let count = 0; count <= MAX_QUEUED_FRAGMENTS + 3; count += 1) pump.push(bytes(1));
		expect(failed).toBe(1);
		expect(pump.queued).toBe(0);
	});

	it('does nothing after a failure, and dispose drops the queue and a pending retry', () => {
		buffer.ranges = [[100, 120]];
		currentTime = 112;
		buffer.removeError = new DOMException('detached', 'InvalidStateError');
		const pump = make();
		pump.push(bytes(10));
		pump.dispose();
		buffer.removeError = undefined;
		vi.advanceTimersByTime(100);
		expect(buffer.removed).toEqual([]);
		expect(pump.queued).toBe(0);
	});

	it('ignores everything after dispose: a late failure, a late pump and a late push', () => {
		const pump = make();
		pump.dispose();
		pump.fail();
		pump.push(bytes(10));
		pump.pump();
		expect(failed).toBe(0);
		expect(buffer.appended).toEqual([]);
	});
});
