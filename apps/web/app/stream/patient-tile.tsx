import { useEffect, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useLocale } from '~/i18n';
import { TileStateMark } from '~/shell/status-mark';
import type { RootState } from '~/store';
import { selectStream, watchRequested, watchStopped, type StreamStatus } from './stream-slice';
import { registerVideo, unregisterVideo } from './video-registry';

export interface PatientTileProps {
	/** `patient-<encounter id>`: the gateway serves it at `/watch/<encounter id>`. */
	streamId: string;
	focused?: boolean;
	focusControl?: React.ReactNode;
}

/**
 * What the clinician sees of the patient's camera. The patient is the producer, so "offline" has two meanings the
 * clinician must tell apart: the camera never came (waiting) and the camera was there and went (lost).
 */
export type PatientView = 'waiting' | 'lost' | 'live' | 'buffering' | 'reconnecting' | 'unauthorized';

export function patientView(status: StreamStatus, wasLive: boolean): PatientView {
	if (status !== 'offline') return status;
	return wasLive ? 'lost' : 'waiting';
}

/**
 * One patient webcam tile: the 360p Stream of an in-progress consultation. It carries a "Patient webcam" mark of its
 * own shape, so it never reads as a Bed. There is no 720p Rendition for a patient: Focus only makes the tile larger.
 */
export function PatientTile({ streamId, focused = false, focusControl }: PatientTileProps) {
	const { t } = useLocale();
	const dispatch = useDispatch();
	const status = useSelector((state: RootState) => selectStream(state, streamId).status);
	const video = useRef<HTMLVideoElement>(null);
	const [wasLive, setWasLive] = useState(false);
	useEffect(() => {
		if (status === 'live') setWasLive(true);
	}, [status]);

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

	const view = patientView(status, wasLive);
	const notes: Record<PatientView, string> = {
		waiting: t.patientTileNoteWaiting,
		lost: t.patientTileNoteLost,
		live: t.patientTileNoteLive,
		buffering: t.patientTileNoteBuffering,
		reconnecting: t.patientTileNoteReconnecting,
		unauthorized: t.tileNoteUnauthorized,
	};
	return (
		<article
			className="tile tile-patient"
			aria-label={t.patientTileName}
			data-kind="patient"
			data-status={status}
			data-view={view}
			data-focused={focused ? '' : undefined}
		>
			<header className="tile-head">
				<h3>{t.patientTileName}</h3>
				<span className="mark mark-patient">{t.patientTileMark}</span>
				{view === 'waiting' ? (
					<span className="mark mark-waiting">{t.patientStateWaiting}</span>
				) : view === 'lost' ? (
					<span className="mark mark-lost">{t.patientStateLost}</span>
				) : (
					<TileStateMark state={view} />
				)}
				{focusControl}
			</header>
			<div className="tile-well">
				<video ref={video} className="tile-video" muted playsInline autoPlay aria-label={t.patientTileVideoLabel}>
					{t.tileVideoFallback}
				</video>
			</div>
			<p className="tile-note" aria-live="polite" aria-atomic="true">
				{notes[view]}
			</p>
		</article>
	);
}
