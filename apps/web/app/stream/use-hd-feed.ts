import { useEffect, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import type { RootState } from '~/store';
import { afterNextFrame } from './frame-callback';
import { selectStream, watchRequested, watchStopped, type StreamStatus } from './stream-slice';
import { registerVideo, unregisterVideo } from './video-registry';

export interface HdFeed {
	/** Goes on the 720p `<video>`, which sits over the warm 360p one. */
	ref: React.RefObject<HTMLVideoElement | null>;
	status: StreamStatus;
	/** The 720p video has presented a frame, so showing it cannot flash black. */
	ready: boolean;
}

/**
 * The 720p feed of one Bed. While `wanted` (hover, keyboard focus or Focus itself) it opens the 720p Stream; the
 * gateway starts it with its cached init segment and last GOP, which begins at a keyframe. `ready` turns true only
 * after the decoder has presented a frame, and false again as soon as the feed stalls or reconnects, so the 360p
 * video underneath is the picture whenever 720p is not provably on screen.
 */
export function useHdFeed(streamId: string, wanted: boolean): HdFeed {
	const dispatch = useDispatch();
	const ref = useRef<HTMLVideoElement>(null);
	const status = useSelector((state: RootState) => selectStream(state, streamId, '720p').status);
	const [presented, setPresented] = useState(false);

	useEffect(() => {
		const element = ref.current;
		if (!wanted || !element) return;
		registerVideo(streamId, element, '720p');
		dispatch(watchRequested({ streamId, rendition: '720p' }));
		return () => {
			dispatch(watchStopped({ streamId, rendition: '720p' }));
			unregisterVideo(streamId, element, '720p');
		};
	}, [dispatch, streamId, wanted]);

	useEffect(() => {
		const element = ref.current;
		if (!wanted || status !== 'live' || !element) {
			setPresented(false);
			return;
		}
		return afterNextFrame(element, () => setPresented(true));
	}, [wanted, status]);

	return { ref, status: wanted ? status : 'buffering', ready: wanted && status === 'live' && presented };
}
