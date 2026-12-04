import { EncounterId } from '@teleward/media-protocol';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Link, useParams } from 'react-router';
import { useLocale } from '~/i18n';
import type { RootState } from '~/store';
import { getPreviewStream, subscribePreview } from './webcam-preview';
import { startRequested, stopRequested, webcamReset, type StopReason, type WebcamPhase } from './webcam-slice';

const STATES = {
	idle: 'webcamStateIdle',
	requesting: 'webcamStateRequesting',
	denied: 'webcamStateDenied',
	'no-camera': 'webcamStateNoCamera',
	unsupported: 'webcamStateUnsupported',
	sharing: 'webcamStateSharing',
	interrupted: 'webcamStateInterrupted',
	'camera-lost': 'webcamStateCameraLost',
	stopped: 'webcamStateStopped',
} as const satisfies Record<WebcamPhase, string>;

const NOTES = {
	idle: 'webcamNoteIdle',
	requesting: 'webcamNoteRequesting',
	denied: 'webcamNoteDenied',
	'no-camera': 'webcamNoteNoCamera',
	unsupported: 'webcamNoteUnsupported',
	sharing: 'webcamNoteSharing',
	'camera-lost': 'webcamNoteCameraLost',
} as const;

const STOPPED_NOTES = {
	user: 'webcamNoteStoppedUser',
	ended: 'webcamNoteStoppedEnded',
	expired: 'webcamNoteStoppedExpired',
	replaced: 'webcamNoteStoppedReplaced',
	failed: 'webcamNoteStoppedFailed',
} as const satisfies Record<StopReason, string>;

/** The patient's own camera, mirrored so they see what the doctor sees. It plays only the local MediaStream. */
function Preview({ label, fallback }: { label: string; fallback: string }) {
	const stream = useSyncExternalStore(subscribePreview, getPreviewStream, () => undefined);
	const video = useRef<HTMLVideoElement>(null);
	useEffect(() => {
		const element = video.current;
		if (element) element.srcObject = stream ?? null;
	}, [stream]);
	return (
		<div className="tile-well" hidden={!stream}>
			<video ref={video} className="tile-video" muted playsInline autoPlay aria-label={label}>
				{fallback}
			</video>
		</div>
	);
}

/**
 * The patient's consultation: share the camera with the doctor. Each state of the sharing is a shape plus a label and
 * a note. Leaving the page stops the camera and the upload.
 */
export function ConsultationPage() {
	const { t } = useLocale();
	const dispatch = useDispatch();
	const { encounterId } = useParams();
	const { phase, attempt, reason } = useSelector((state: RootState) => state.webcam);
	const valid = EncounterId.safeParse(encounterId).success;

	// Leaving the page (or the consultation id changing) ends the sharing: the camera light goes off.
	useEffect(() => {
		dispatch(webcamReset());
		return () => {
			dispatch(stopRequested());
		};
	}, [dispatch, encounterId]);

	const note =
		phase === 'interrupted'
			? t.webcamNoteInterrupted(attempt)
			: phase === 'stopped'
				? t[STOPPED_NOTES[reason ?? 'user']]
				: t[NOTES[phase]];
	const active = phase === 'requesting' || phase === 'sharing' || phase === 'interrupted';
	return (
		<>
			<header className="page-head">
				<h1>{t.consultationTitle}</h1>
				<Link to="/signed-in">{t.consultationBack}</Link>
			</header>
			<section className="panel" aria-labelledby="webcam-title">
				<h2 id="webcam-title" className="sr-only">
					{t.consultationTitle}
				</h2>
				{valid ? (
					<>
						<p>{t.consultationIntro}</p>
						<p>
							<span className={`mark mark-webcam mark-webcam-${phase}`} data-phase={phase}>
								{t[STATES[phase]]}
							</span>
						</p>
						<p aria-live="polite" aria-atomic="true" className="webcam-note">
							{note}
						</p>
						<Preview label={t.consultationPreviewLabel} fallback={t.consultationPreviewFallback} />
						{active ? (
							<button type="button" className="btn" onClick={() => dispatch(stopRequested())}>
								{t.consultationStop}
							</button>
						) : (
							<button
								type="button"
								className="btn btn-primary"
								onClick={() => dispatch(startRequested({ encounterId: encounterId! }))}
							>
								{phase === 'idle' ? t.consultationShare : t.consultationTryAgain}
							</button>
						)}
					</>
				) : (
					<p role="alert">{t.consultationInvalid}</p>
				)}
			</section>
		</>
	);
}
