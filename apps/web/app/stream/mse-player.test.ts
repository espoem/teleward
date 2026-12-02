import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMsePlayer, type PlayerEvent } from './mse-player';

// A MediaSource whose SourceBuffers the test can fire events on. Node has no MSE; Playwright covers the real one.
class FakeSourceBuffer extends EventTarget {
	updating = false;
	ranges: [number, number][] = [];
	get buffered() {
		const ranges = this.ranges;
		return {
			length: ranges.length,
			start: (index: number) => ranges[index]![0],
			end: (index: number) => ranges[index]![1],
		};
	}
	appendBuffer = vi.fn<() => void>();
	remove = vi.fn<() => void>();
}

const sources: FakeMediaSource[] = [];
class FakeMediaSource extends EventTarget {
	static isTypeSupported = () => true;
	readyState = 'closed';
	buffer = new FakeSourceBuffer();
	constructor() {
		super();
		sources.push(this);
	}
	addSourceBuffer() {
		return this.buffer;
	}
	open() {
		this.readyState = 'open';
		this.dispatchEvent(new Event('sourceopen'));
	}
}

class FakeVideo extends EventTarget {
	currentTime = 0;
	disableRemotePlayback = false;
	src = '';
	play = vi.fn<() => Promise<void>>(() => Promise.resolve());
	removeAttribute = vi.fn<() => void>();
	load = vi.fn<() => void>();
}

const codec = { profile: 0x42, constraints: 0xc0, level: 0x1e } as never;
let video: FakeVideo;

beforeEach(() => {
	sources.length = 0;
	video = new FakeVideo();
	vi.stubGlobal('window', { MediaSource: FakeMediaSource });
	vi.stubGlobal('URL', { createObjectURL: () => 'blob:fake', revokeObjectURL: () => undefined });
});
afterEach(() => vi.unstubAllGlobals());

function startTwoTimelines() {
	const player = createMsePlayer(video as unknown as HTMLVideoElement);
	const events: PlayerEvent[] = [];
	player.subscribe((event) => events.push(event));
	player.reset(codec);
	sources[0]!.open();
	player.reset(codec);
	sources[1]!.open();
	return { player, events, oldBuffer: sources[0]!.buffer, newBuffer: sources[1]!.buffer };
}

describe('the MSE player after reset', () => {
	it('ignores a late error from the SourceBuffer that reset left behind', () => {
		const { events, oldBuffer, newBuffer } = startTwoTimelines();
		oldBuffer.dispatchEvent(new Event('error'));
		expect(events).not.toContain('failed');
		newBuffer.dispatchEvent(new Event('error'));
		expect(events).toEqual(['failed']);
	});

	it('ignores a late updateend from the SourceBuffer that reset left behind: the playhead stays put', () => {
		const { oldBuffer, newBuffer } = startTwoTimelines();
		// The new timeline has started playing near 2 s; the old buffer still believes in a timeline near 99 s.
		newBuffer.ranges = [[1, 4]];
		newBuffer.dispatchEvent(new Event('updateend'));
		video.currentTime = 2;
		oldBuffer.ranges = [[99, 120]];
		oldBuffer.dispatchEvent(new Event('updateend'));
		expect(video.currentTime).toBe(2);
	});
});
