import {
	BEARER_SUBPROTOCOL_PREFIX,
	CLOSE_CONSULTATION_ENDED,
	CLOSE_SESSION_EXPIRED,
	CLOSE_UPLOAD_REPLACED,
	consultationPath,
	EncounterId,
	UPLOAD_SUBPROTOCOL,
} from '@teleward/media-protocol';
import { ExponentialBackoff } from 'cockatiel';
import { eventChannel, type EventChannel } from 'redux-saga';
import { call, delay, put, race, take, takeLatest } from 'redux-saga/effects';
import { getSession } from '~/auth';
import { startConnectionTrace } from '~/telemetry/trace';
import { mediaGatewayUrl, webcamReconnect } from '~/stream/media-config';
import { setPreviewStream } from './webcam-preview';
import { phaseChanged, startRequested, stopRequested, type StopReason } from './webcam-slice';

/** MIME types in the order the ticket asks: fragmented MP4 with H.264 first (Chromium, WebKit), WebM with VP8 after (Firefox). */
export const RECORDER_MIME_TYPES = ['video/mp4;codecs=avc1', 'video/webm;codecs=vp8'] as const;

/** The first MIME type `isTypeSupported` accepts, or undefined when the browser records neither. */
export function pickMimeType(isTypeSupported: (mimeType: string) => boolean): string | undefined {
	return RECORDER_MIME_TYPES.find((mimeType) => isTypeSupported(mimeType));
}

/** What the saga needs of a MediaRecorder: events `dataavailable`, `stop` and `error`, and start and stop. */
export interface RecorderLike extends EventTarget {
	readonly state: 'inactive' | 'recording' | 'paused';
	start(timesliceMs: number): void;
	stop(): void;
}

export interface WebcamDeps {
	gatewayUrl: () => string;
	/** The signed-in user's access token, or undefined when nobody is signed in. */
	accessToken: () => string | undefined;
	getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
	/** The MIME type to record with, or undefined when the browser supports none of them. */
	mimeType: () => string | undefined;
	createRecorder: (stream: MediaStream, mimeType: string) => RecorderLike;
	createSocket: (url: URL, protocols: string[]) => WebSocket;
	/** Reconnect delays in milliseconds: the first and the largest. */
	backoff: { initialDelay: number; maxDelay: number };
	/** Consecutive failed connections before sharing gives up. */
	maxAttempts: number;
	/** A connection that carried video at least this long (milliseconds) was healthy: the attempt count starts over. */
	healthyAfterMs: number;
	/** How often the tracks are checked for an end that fired no `ended` event (`track.stop()` fires none). */
	trackCheckMs: number;
}

/** A 360p picture is all the grid plays, and the gateway re-encodes to it anyway, so ask for no more than that. */
const CONSTRAINTS: MediaStreamConstraints = {
	video: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 25 } },
	audio: false,
};
/** Bits per second the recorder is asked for: well under the gateway's cap, and enough for 360p. */
const VIDEO_BITS_PER_SECOND = 800_000;
/** One chunk every second; Chromium's MP4 recorder cuts one fragment per keyframe, so this is also its keyframe interval. */
const TIMESLICE_MS = 1000;
/** A socket whose send buffer holds this much cannot keep up: it is dropped and the upload reconnects at the live edge. */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

export const defaultWebcamDeps: WebcamDeps = {
	gatewayUrl: mediaGatewayUrl,
	accessToken: () => getSession()?.accessToken,
	getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
	mimeType: () =>
		typeof MediaRecorder === 'undefined' ? undefined : pickMimeType((m) => MediaRecorder.isTypeSupported(m)),
	createRecorder: (stream, mimeType) =>
		// `videoKeyFrameIntervalDuration` is Chromium's: without it the MP4 recorder waits for a keyframe that comes every five
		// seconds or more. Other engines ignore an unknown dictionary member.
		new MediaRecorder(stream, {
			mimeType,
			videoBitsPerSecond: VIDEO_BITS_PER_SECOND,
			videoKeyFrameIntervalDuration: TIMESLICE_MS,
		} as MediaRecorderOptions),
	createSocket: (url, protocols) => new WebSocket(url, protocols),
	backoff: { initialDelay: 500, maxDelay: webcamReconnect().maxDelayMs },
	maxAttempts: webcamReconnect().attempts,
	healthyAfterMs: 5000,
	trackCheckMs: 1000,
};

/** The phase a `getUserMedia` failure means. NotAllowedError is a refusal; anything else is a camera that cannot be used. */
export function phaseOfCameraError(error: unknown): 'denied' | 'no-camera' {
	const name = error instanceof DOMException ? error.name : undefined;
	return name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'no-camera';
}

const stopTracks = (stream: MediaStream) => {
	for (const track of stream.getTracks()) track.stop();
};
const cameraEnded = (stream: MediaStream) => stream.getVideoTracks().every((track) => track.readyState === 'ended');

/**
 * Asks for the camera. If this saga is cancelled while the browser is still asking (the page was left, or a development
 * double-mount), the promise still resolves later with a live camera nobody holds: it is stopped on arrival.
 */
function* acquireCamera(deps: WebcamDeps) {
	const pending = deps.getUserMedia(CONSTRAINTS);
	let handedOver = false;
	try {
		const stream: MediaStream = yield call(() => pending);
		handedOver = true;
		return stream;
	} finally {
		if (!handedOver) void pending.then(stopTracks, () => undefined);
	}
}

type ConnectionEvent =
	| { kind: 'open' }
	| { kind: 'closed'; code: number }
	| { kind: 'camera-ended' }
	| { kind: 'recorder-stopped' }
	| { kind: 'recorder-failed' };

/**
 * One upload connection: the socket and one new recording of the camera. A recording that starts mid-stream has no
 * container header, so a reconnect never resumes the old recorder; it starts a new one and the gateway starts a new
 * transcoder. The channel ends when its consumer closes it.
 */
function connect(
	deps: WebcamDeps,
	stream: MediaStream,
	mimeType: string,
	encounterId: EncounterId,
	token: string,
): EventChannel<ConnectionEvent> {
	return eventChannel<ConnectionEvent>((emit) => {
		const url = new URL(consultationPath('upload', encounterId), deps.gatewayUrl());
		const connection = startConnectionTrace('webcam.upload');
		const socket = deps.createSocket(url, [
			UPLOAD_SUBPROTOCOL,
			`${BEARER_SUBPROTOCOL_PREFIX}${token}`,
			...connection.subprotocols,
		]);
		let recorder: RecorderLike | undefined;
		let closing = false;

		const onChunk = (event: Event) => {
			const { data } = event as Event & { data: Blob };
			if (data.size === 0 || socket.readyState !== WebSocket.OPEN) return;
			if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
				socket.close(1000, 'too slow');
				return;
			}
			// A Blob is sent in order, which an `arrayBuffer()` promise per chunk would not guarantee.
			socket.send(data);
		};
		const onRecorderStop = () => {
			if (!closing) emit({ kind: 'recorder-stopped' });
		};
		const onRecorderError = () => {
			if (!closing) emit({ kind: 'recorder-failed' });
		};
		socket.addEventListener('open', () => {
			emit({ kind: 'open' });
			try {
				recorder = deps.createRecorder(stream, mimeType);
				recorder.addEventListener('dataavailable', onChunk);
				recorder.addEventListener('stop', onRecorderStop);
				recorder.addEventListener('error', onRecorderError);
				recorder.start(TIMESLICE_MS);
			} catch {
				emit({ kind: 'recorder-failed' });
			}
		});
		socket.addEventListener('close', (event) => {
			connection.end();
			emit({ kind: 'closed', code: event.code });
		});

		// `track.stop()` and a vanished device do not always fire `ended`, so the tracks are also polled.
		const onEnded = () => emit({ kind: 'camera-ended' });
		for (const track of stream.getTracks()) track.addEventListener('ended', onEnded);
		const watchdog = setInterval(() => {
			if (cameraEnded(stream)) onEnded();
		}, deps.trackCheckMs);

		return () => {
			closing = true;
			connection.end();
			clearInterval(watchdog);
			for (const track of stream.getTracks()) track.removeEventListener('ended', onEnded);
			if (recorder) {
				recorder.removeEventListener('dataavailable', onChunk);
				try {
					if (recorder.state !== 'inactive') recorder.stop();
				} catch {
					// A recorder whose tracks already ended may refuse to stop; it is finished either way.
				}
			}
			if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
				socket.close(1000, 'done');
		};
	});
}

type Outcome =
	| { kind: 'camera-lost' }
	| { kind: 'ended'; reason: StopReason }
	| { kind: 'dropped'; carriedVideoMs: number };

/** One connection until it ends, for any reason. */
function* uploadSession(
	deps: WebcamDeps,
	stream: MediaStream,
	mimeType: string,
	encounterId: EncounterId,
	token: string,
	attempt: number,
) {
	const channel: EventChannel<ConnectionEvent> = yield call(connect, deps, stream, mimeType, encounterId, token);
	let openedAt: number | undefined;
	try {
		while (true) {
			const event: ConnectionEvent = yield take(channel);
			switch (event.kind) {
				case 'open':
					openedAt = Date.now();
					yield put(phaseChanged({ phase: 'sharing', attempt }));
					break;
				case 'camera-ended':
					return { kind: 'camera-lost' } satisfies Outcome;
				case 'recorder-stopped':
					// The recorder stops by itself when every track ended; otherwise it is a failure of this recording only.
					if (cameraEnded(stream)) return { kind: 'camera-lost' } satisfies Outcome;
					return {
						kind: 'dropped',
						carriedVideoMs: openedAt === undefined ? 0 : Date.now() - openedAt,
					} satisfies Outcome;
				case 'recorder-failed':
					return {
						kind: 'dropped',
						carriedVideoMs: openedAt === undefined ? 0 : Date.now() - openedAt,
					} satisfies Outcome;
				case 'closed':
					// The browser cannot read an upgrade status, so the gateway says why it ended a call in the close code.
					if (event.code === CLOSE_CONSULTATION_ENDED) return { kind: 'ended', reason: 'ended' } satisfies Outcome;
					if (event.code === CLOSE_SESSION_EXPIRED) return { kind: 'ended', reason: 'expired' } satisfies Outcome;
					if (event.code === CLOSE_UPLOAD_REPLACED) return { kind: 'ended', reason: 'replaced' } satisfies Outcome;
					return {
						kind: 'dropped',
						carriedVideoMs: openedAt === undefined ? 0 : Date.now() - openedAt,
					} satisfies Outcome;
			}
		}
	} finally {
		channel.close();
	}
}

/** Keeps the camera uploading until the consultation ends, the camera is lost, or the connection cannot be kept. */
function* keepSharing(deps: WebcamDeps, stream: MediaStream, mimeType: string, encounterId: EncounterId) {
	const retry = new ExponentialBackoff(deps.backoff);
	let backoff = retry.next();
	let attempt = 0;
	while (true) {
		const token = deps.accessToken();
		if (!token) {
			yield put(phaseChanged({ phase: 'stopped', reason: 'expired' }));
			return;
		}
		let outcome: Outcome;
		try {
			outcome = yield call(uploadSession, deps, stream, mimeType, encounterId, token, attempt);
		} catch (error) {
			console.error('The webcam upload failed; reconnecting.', error);
			outcome = { kind: 'dropped', carriedVideoMs: 0 };
		}
		if (outcome.kind === 'camera-lost') {
			yield put(phaseChanged({ phase: 'camera-lost' }));
			return;
		}
		if (outcome.kind === 'ended') {
			yield put(phaseChanged({ phase: 'stopped', reason: outcome.reason }));
			return;
		}
		// A connection that carried video for a while was healthy, so the next failure starts the backoff over.
		if (outcome.carriedVideoMs >= deps.healthyAfterMs) {
			attempt = 0;
			backoff = retry.next();
		}
		attempt += 1;
		if (attempt > deps.maxAttempts) {
			yield put(phaseChanged({ phase: 'stopped', reason: 'failed' }));
			return;
		}
		yield put(phaseChanged({ phase: 'interrupted', attempt }));
		yield delay(backoff.duration);
		backoff = backoff.next(undefined);
	}
}

/** The camera, the connection and the preview of one sharing. Ending it, however it ends, stops every track. */
function* run(deps: WebcamDeps, mimeType: string, encounterId: EncounterId) {
	let stream: MediaStream | undefined;
	try {
		try {
			stream = yield call(acquireCamera, deps);
		} catch (error) {
			yield put(phaseChanged({ phase: phaseOfCameraError(error) }));
			return;
		}
		setPreviewStream(stream);
		yield call(keepSharing, deps, stream!, mimeType, encounterId);
	} finally {
		// Always, on every path including cancellation: no track outlives the sharing.
		if (stream) stopTracks(stream);
		setPreviewStream(undefined);
	}
}

export function createWebcamSaga(deps: WebcamDeps = defaultWebcamDeps) {
	function* share(action: ReturnType<typeof startRequested>) {
		const encounterId = EncounterId.safeParse(action.payload.encounterId);
		if (!encounterId.success) {
			yield put(phaseChanged({ phase: 'stopped', reason: 'failed' }));
			return;
		}
		const mimeType = deps.mimeType();
		if (!mimeType) {
			yield put(phaseChanged({ phase: 'unsupported' }));
			return;
		}
		// Stop (the button, leaving the page) also ends a request the browser is still asking the patient about.
		const raced: { stopped?: unknown } = yield race({
			sharing: call(run, deps, mimeType, encounterId.data),
			stopped: take(stopRequested.match),
		});
		if (raced.stopped) yield put(phaseChanged({ phase: 'stopped', reason: 'user' }));
	}
	return function* webcamSaga() {
		yield takeLatest(startRequested.match, share);
	};
}
