import { useEffect, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useLocale } from '~/i18n';
import type { RootState } from '~/store';
import { TileStateMark } from '~/shell/status-mark';
import { afterNextFrame } from './frame-callback';
import { beginFocusSwitch, cancelFocusSwitch, completeFocusSwitch } from './focus-latency';
import { selectStream, watchRequested, watchStopped, type StreamStatus } from './stream-slice';
import { useHdFeed } from './use-hd-feed';
import { registerVideo, unregisterVideo } from './video-registry';

const NOTES = {
	buffering: 'tileNoteBuffering',
	live: 'tileNoteLive',
	reconnecting: 'tileNoteReconnecting',
	offline: 'tileNoteOffline',
	unauthorized: 'tileNoteUnauthorized',
} as const satisfies Record<StreamStatus, string>;

export interface BedTileProps {
	streamId: string;
	number: number;
	/** The Bed in Focus: its 720p video shows over the warm 360p one as soon as it has presented a frame. */
	focused?: boolean;
	/** The input event time of the request that put this Bed in Focus; the start of the latency measurement. */
	focusedAt?: number;
	/** Hover or keyboard focus is on this Bed: open its 720p feed ahead of a Focus request. */
	preload?: boolean;
	/** The Focus toggle, drawn in the tile header; the grid owns what it does and its roving tabindex. */
	focusControl?: React.ReactNode;
}

/**
 * One Bed's live video: the warm 360p Stream in a dark well, with its Tile state as a shape and a label. A second
 * 720p video lies over it, transparent until 720p provably shows a frame, so a Focus switch never shows black: the
 * 360p picture stays on screen underneath until then. Both elements are registered by feed and the saga drives the
 * connections; this component only starts and stops the watches.
 */
export function BedTile({ streamId, number, focused = false, focusedAt, preload = false, focusControl }: BedTileProps) {
	const { t } = useLocale();
	const dispatch = useDispatch();
	const status = useSelector((state: RootState) => selectStream(state, streamId).status);
	const video = useRef<HTMLVideoElement>(null);
	const hd = useHdFeed(streamId, focused || preload);
	const bed = t.bedName(number);
	const hdShown = focused && hd.ready;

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

	// A Focus request starts a latency sample. Whether 720p was warm is read once, when the request arrives.
	const readyWhenRequested = useRef(hd.ready);
	readyWhenRequested.current = hd.ready;
	useEffect(() => {
		if (!focused || focusedAt === undefined) return;
		beginFocusSwitch(streamId, focusedAt, readyWhenRequested.current);
		return () => cancelFocusSwitch(streamId);
	}, [focused, focusedAt, streamId]);

	// The sample ends when the frame after the swap is presented: the first 720p frame the clinician sees.
	useEffect(() => {
		const element = hd.ref.current;
		if (!hdShown || !element) return;
		return afterNextFrame(element, (now) => completeFocusSwitch(streamId, now));
	}, [hdShown, hd.ref, streamId]);

	// A 720p feed that is reconnecting is said so only while the 360p picture really is up underneath. When the 360p feed
	// is offline or reconnecting too, its own state shows: the note must never claim a picture the well does not have.
	const shownStatus: StreamStatus = hdShown
		? 'live'
		: focused && hd.status === 'reconnecting' && status === 'live'
			? 'reconnecting'
			: status;
	const note = hdShown ? t.tileNoteLiveHd : shownStatus !== status ? t.tileNoteReconnectingHd : t[NOTES[status]];

	return (
		<article
			className="tile"
			aria-label={bed}
			data-status={shownStatus}
			data-focused={focused ? '' : undefined}
			data-hd={hdShown ? 'shown' : hd.ready ? 'ready' : 'off'}
		>
			<header className="tile-head">
				<h3>{bed}</h3>
				<TileStateMark state={shownStatus} />
				{focusControl}
			</header>
			<div className="tile-well">
				<video ref={video} className="tile-video" muted playsInline autoPlay aria-label={t.tileVideoLabel(bed)}>
					{t.tileVideoFallback}
				</video>
				<video
					ref={hd.ref}
					className="tile-video tile-video-hd"
					muted
					playsInline
					autoPlay
					aria-hidden={!hdShown}
					aria-label={t.tileVideoLabelHd(bed)}
					data-rendition="720p"
				/>
			</div>
			{/* A polite live region: a screen reader hears each change of state without being interrupted. */}
			<p className="tile-note" aria-live="polite" aria-atomic="true">
				{note}
			</p>
		</article>
	);
}
