// A `<video>` element is not serializable, so it cannot travel in an action or live in the store. The tile
// registers its element here before it asks for the Stream, and the saga reads it by Stream id.
const videos = new Map<string, HTMLVideoElement>();

export function registerVideo(streamId: string, video: HTMLVideoElement): void {
	videos.set(streamId, video);
}

export function unregisterVideo(streamId: string, video: HTMLVideoElement): void {
	if (videos.get(streamId) === video) videos.delete(streamId);
}

export const videoOf = (streamId: string): HTMLVideoElement | undefined => videos.get(streamId);
