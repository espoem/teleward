// A `<video>` element is not serializable, so it cannot travel in an action or live in the store. The tile
// registers its element here before it asks for the Stream, and the saga reads it by Stream id.
//
// The map hangs off `globalThis` so that a hot-reloaded copy of this module (development only) shares it with the
// copy the saga still holds, instead of each seeing its own empty map.
const KEY = Symbol.for('teleward.videoRegistry');
const store = globalThis as { [KEY]?: Map<string, HTMLVideoElement> };
const videos = (store[KEY] ??= new Map<string, HTMLVideoElement>());

export function registerVideo(streamId: string, video: HTMLVideoElement): void {
	videos.set(streamId, video);
}

/** Forgets `video`, unless a newer element has registered for the Stream since (a remount registers before the old one unmounts). */
export function unregisterVideo(streamId: string, video: HTMLVideoElement): void {
	if (videos.get(streamId) === video) videos.delete(streamId);
}

/** The Stream's element, or undefined when none is mounted. An element that left the document is forgotten. */
export function videoOf(streamId: string): HTMLVideoElement | undefined {
	const video = videos.get(streamId);
	if (video && video.isConnected === false) {
		videos.delete(streamId);
		return undefined;
	}
	return video;
}
