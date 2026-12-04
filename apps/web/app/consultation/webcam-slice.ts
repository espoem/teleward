import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

/**
 * Where the patient's webcam sharing is. Each phase is a shape plus a label on the page (consultation-page.tsx):
 * - `requesting`: the browser is asking the patient for permission.
 * - `denied`: the patient or the browser refused the camera (NotAllowedError).
 * - `no-camera`: there is no camera, or none that can be used (NotFoundError, NotReadableError).
 * - `unsupported`: the browser records neither fragmented MP4 nor WebM.
 * - `sharing`: video is going to the gateway.
 * - `interrupted`: the upload connection dropped; it reconnects with a new recording of the same camera.
 * - `camera-lost`: the camera stopped (the track ended, or the device was unplugged). Nothing is uploaded.
 * - `stopped`: sharing ended for the `reason`. Every track was stopped.
 */
export type WebcamPhase =
	| 'idle'
	| 'requesting'
	| 'denied'
	| 'no-camera'
	| 'unsupported'
	| 'sharing'
	| 'interrupted'
	| 'camera-lost'
	| 'stopped';

/** Why sharing stopped: the patient pressed Stop or left the page, the consultation ended, the sign-in ran out, or the upload gave up. */
export type StopReason = 'user' | 'ended' | 'expired' | 'replaced' | 'failed';

export interface WebcamState {
	phase: WebcamPhase;
	/** Consecutive failed connections; 0 while the upload is healthy. */
	attempt: number;
	reason: StopReason | undefined;
}

const initialState: WebcamState = { phase: 'idle', attempt: 0, reason: undefined };

const slice = createSlice({
	name: 'webcam',
	initialState,
	reducers: {
		startRequested(state, _action: PayloadAction<{ encounterId: string }>) {
			state.phase = 'requesting';
			state.attempt = 0;
			state.reason = undefined;
		},
		stopRequested() {
			// The saga ends the sharing and reports `stopped`; nothing changes here, so a stop with nothing running is a no-op.
		},
		reset() {
			// A new visit to the page starts from `idle`; a running sharing is stopped by `stopRequested` first.
			return initialState;
		},
		phaseChanged(state, action: PayloadAction<{ phase: WebcamPhase; attempt?: number; reason?: StopReason }>) {
			state.phase = action.payload.phase;
			state.attempt = action.payload.attempt ?? 0;
			state.reason = action.payload.reason;
		},
	},
});

export const { startRequested, stopRequested, phaseChanged, reset: webcamReset } = slice.actions;
export const webcamReducer = slice.reducer;
