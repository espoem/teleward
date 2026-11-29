import { useEffect, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useLocale } from '~/i18n';
import type { RootState } from '~/store';
import { TileStateMark } from '~/shell/status-mark';
import { selectStream, watchRequested, watchStopped, type StreamStatus } from './stream-slice';
import { registerVideo, unregisterVideo } from './video-registry';

const NOTES = {
	buffering: 'tileNoteBuffering',
	live: 'tileNoteLive',
	reconnecting: 'tileNoteReconnecting',
	offline: 'tileNoteOffline',
} as const satisfies Record<StreamStatus, string>;

interface BedTileProps {
	streamId: string;
	number: number;
}

/**
 * One Bed's live video: the 360p Stream in a dark well, with its Tile state as a shape and a label. The element is
 * registered by Stream id and the saga drives the connection; this component only starts and stops the watch.
 */
export function BedTile({ streamId, number }: BedTileProps) {
	const { t } = useLocale();
	const dispatch = useDispatch();
	const status = useSelector((state: RootState) => selectStream(state, streamId).status);
	const video = useRef<HTMLVideoElement>(null);
	const bed = t.bedName(number);

	useEffect(() => {
		const element = video.current;
		if (!element) return;
		registerVideo(streamId, element);
		dispatch(watchRequested({ streamId }));
		return () => {
			dispatch(watchStopped({ streamId }));
			unregisterVideo(streamId, element);
		};
	}, [dispatch, streamId]);

	return (
		<article className="tile" aria-label={bed} data-status={status}>
			<header className="tile-head">
				<h3>{bed}</h3>
				<TileStateMark state={status} />
			</header>
			<video ref={video} className="tile-video" muted playsInline autoPlay aria-label={t.tileVideoLabel(bed)}>
				{t.tileVideoFallback}
			</video>
			{/* A polite live region: a screen reader hears each change of state without being interrupted. */}
			<p className="tile-note" aria-live="polite" aria-atomic="true">
				{t[NOTES[status]]}
			</p>
		</article>
	);
}
