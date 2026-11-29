/**
 * Calls `callback` with a timestamp (on the `performance.now()` clock) once the video has presented its next frame,
 * and returns a function that cancels the wait. `requestVideoFrameCallback` is the exact signal (Chromium, Firefox
 * and WebKit all have it); the fallback polls the decoder's frame count once per animation frame.
 */
export function afterNextFrame(video: HTMLVideoElement, callback: (now: number) => void): () => void {
	if (typeof video.requestVideoFrameCallback === 'function') {
		const handle = video.requestVideoFrameCallback((now) => callback(now));
		return () => video.cancelVideoFrameCallback(handle);
	}
	const framesBefore = video.getVideoPlaybackQuality().totalVideoFrames;
	let animation = 0;
	const poll = () => {
		if (video.getVideoPlaybackQuality().totalVideoFrames > framesBefore) callback(performance.now());
		else animation = requestAnimationFrame(poll);
	};
	animation = requestAnimationFrame(poll);
	return () => cancelAnimationFrame(animation);
}
