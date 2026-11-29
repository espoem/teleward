import { DEFAULT_RENDITION, type Rendition } from '@teleward/media-protocol';
import { feedKey } from './stream-slice';

// A `<video>` element is not serializable, so it cannot travel in an action or live in the store. The tile
// registers its element here before it asks for the Stream, and the saga reads it by Stream id.
//
// The map hangs off `globalThis` so that a hot-reloaded copy of this module (development only) shares it with the
// copy the saga still holds, instead of each seeing its own empty map.
const KEY = Symbol.for('teleward.videoRegistry');
const store = globalThis as { [KEY]?: Map<string, HTMLVideoElement> };
const videos = (store[KEY] ??= new Map<string, HTMLVideoElement>());

const keyOf = (streamId: string, rendition: Rendition) => feedKey({ streamId, rendition });

export function registerVideo(
	streamId: string,
	video: HTMLVideoElement,
	rendition: Rendition = DEFAULT_RENDITION,
): void {
	videos.set(keyOf(streamId, rendition), video);
}

/** Forgets `video`, unless a newer element has registered for the Stream since (a remount registers before the old one unmounts). */
export function unregisterVideo(
	streamId: string,
	video: HTMLVideoElement,
	rendition: Rendition = DEFAULT_RENDITION,
): void {
	const key = keyOf(streamId, rendition);
	if (videos.get(key) === video) videos.delete(key);
}

/** The Stream's element, or undefined when none is mounted. An element that left the document is forgotten. */
export function videoOf(streamId: string, rendition: Rendition = DEFAULT_RENDITION): HTMLVideoElement | undefined {
	const key = keyOf(streamId, rendition);
	const video = videos.get(key);
	if (video && video.isConnected === false) {
		videos.delete(key);
		return undefined;
	}
	return video;
}
