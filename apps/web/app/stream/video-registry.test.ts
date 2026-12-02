import { describe, expect, it } from 'vitest';
import { registerVideo, unregisterVideo, videoOf } from './video-registry';

function mounted(): HTMLVideoElement {
	const element = document.createElement('video');
	document.body.append(element);
	return element;
}

describe('the video registry', () => {
	it('survives a StrictMode remount: the new element registers before the old one unregisters', () => {
		const first = mounted();
		registerVideo('bed-1', first);
		const second = mounted();
		registerVideo('bed-1', second);
		unregisterVideo('bed-1', first);
		expect(videoOf('bed-1')).toBe(second);
		unregisterVideo('bed-1', second);
		expect(videoOf('bed-1')).toBeUndefined();
	});

	it('keeps the 360p and the 720p element of one Bed apart', () => {
		const sd = mounted();
		const hd = mounted();
		registerVideo('bed-4', sd);
		registerVideo('bed-4', hd, '720p');
		expect(videoOf('bed-4')).toBe(sd);
		expect(videoOf('bed-4', '720p')).toBe(hd);
		unregisterVideo('bed-4', hd, '720p');
		expect(videoOf('bed-4', '720p')).toBeUndefined();
		expect(videoOf('bed-4')).toBe(sd);
	});

	it('forgets an element that left the document without unregistering', () => {
		const element = mounted();
		registerVideo('bed-2', element);
		element.remove();
		expect(videoOf('bed-2')).toBeUndefined();
	});

	it('shares one map with a reloaded copy of the module', async () => {
		const element = mounted();
		registerVideo('bed-3', element);
		// A query string makes Vite evaluate the module a second time, as hot reload does.
		const specifier = './video-registry.ts?reloaded';
		const reloaded = (await import(/* @vite-ignore */ specifier)) as typeof import('./video-registry');
		expect(reloaded.videoOf('bed-3')).toBe(element);
	});
});
