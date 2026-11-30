import { afterEach, describe, expect, it, vi } from 'vitest';
import { afterNextFrame } from './frame-callback';

afterEach(() => vi.unstubAllGlobals());

describe('afterNextFrame', () => {
	it('uses requestVideoFrameCallback when the browser has it, and cancels it on request', () => {
		const requested: ((now: number) => void)[] = [];
		const cancelled: number[] = [];
		const video = {
			requestVideoFrameCallback: (callback: (now: number) => void) => requested.push(callback),
			cancelVideoFrameCallback: (handle: number) => cancelled.push(handle),
		} as unknown as HTMLVideoElement;
		const seen: number[] = [];
		const cancel = afterNextFrame(video, (now) => seen.push(now));
		requested[0]!(1234);
		expect(seen).toEqual([1234]);
		cancel();
		expect(cancelled).toEqual([1]);
	});

	it('falls back to counting decoded frames once per animation frame', () => {
		let frames = 10;
		const video = { getVideoPlaybackQuality: () => ({ totalVideoFrames: frames }) } as unknown as HTMLVideoElement;
		const animations: (() => void)[] = [];
		vi.stubGlobal('requestAnimationFrame', (callback: () => void) => animations.push(callback));
		vi.stubGlobal('cancelAnimationFrame', () => undefined);
		const seen: number[] = [];
		afterNextFrame(video, (now) => seen.push(now));
		animations.shift()!();
		expect(seen).toEqual([]);
		frames = 11;
		animations.shift()!();
		expect(seen).toHaveLength(1);
		expect(animations).toHaveLength(0);
	});

	it('does not call back after the fallback was cancelled', () => {
		let frames = 0;
		const video = { getVideoPlaybackQuality: () => ({ totalVideoFrames: frames }) } as unknown as HTMLVideoElement;
		const cancelled: number[] = [];
		vi.stubGlobal('requestAnimationFrame', () => 7);
		vi.stubGlobal('cancelAnimationFrame', (handle: number) => cancelled.push(handle));
		const seen: number[] = [];
		afterNextFrame(video, (now) => seen.push(now))();
		frames = 5;
		expect(cancelled).toEqual([7]);
		expect(seen).toEqual([]);
	});

	it('survives a browser with neither frame API: it waits for the playhead to move', () => {
		const listeners = new Map<string, () => void>();
		const video = {
			currentTime: 5,
			addEventListener: (name: string, listener: () => void) => listeners.set(name, listener),
			removeEventListener: (name: string) => listeners.delete(name),
		} as unknown as HTMLVideoElement;
		const seen: number[] = [];
		afterNextFrame(video, (now) => seen.push(now));
		listeners.get('timeupdate')!();
		expect(seen).toEqual([]);
		(video as { currentTime: number }).currentTime = 5.04;
		listeners.get('timeupdate')!();
		expect(seen).toHaveLength(1);
		expect(listeners.has('timeupdate')).toBe(false);
	});

	it('stops waiting for the playhead when cancelled', () => {
		const listeners = new Map<string, () => void>();
		const video = {
			currentTime: 0,
			addEventListener: (name: string, listener: () => void) => listeners.set(name, listener),
			removeEventListener: (name: string) => listeners.delete(name),
		} as unknown as HTMLVideoElement;
		afterNextFrame(video, () => undefined)();
		expect(listeners.size).toBe(0);
	});
});
