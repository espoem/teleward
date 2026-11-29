/**
 * Focus switch latency, measured in the page so a test (and later a real-user monitor) reads it from the
 * Performance timeline: from the user's key press or click to the first 720p frame presented in the Focus view.
 * Each switch becomes one `performance.measure('teleward:focus-switch')` whose `detail` says which Bed it was and
 * whether the 720p feed was already warm (preloaded by hover or keyboard focus) when the user asked.
 */
export const FOCUS_SWITCH_MEASURE = 'teleward:focus-switch';

export interface FocusSwitchDetail {
	streamId: string;
	/** True when the 720p feed had already presented a frame at the moment of the request. */
	warm: boolean;
}

const pending = new Map<string, { startedAt: number; warm: boolean }>();

/** `startedAt` is the input event's `timeStamp`, which is on the same clock as `performance.now()`. */
export function beginFocusSwitch(streamId: string, startedAt: number, warm: boolean): void {
	pending.set(streamId, { startedAt, warm });
}

/** Records the switch as presented at `presentedAt`. Does nothing when no switch is pending for the Bed. */
export function completeFocusSwitch(streamId: string, presentedAt: number): void {
	const switchStarted = pending.get(streamId);
	if (!switchStarted) return;
	pending.delete(streamId);
	const detail: FocusSwitchDetail = { streamId, warm: switchStarted.warm };
	performance.measure(FOCUS_SWITCH_MEASURE, {
		start: switchStarted.startedAt,
		end: Math.max(presentedAt, switchStarted.startedAt),
		detail,
	});
}

/** The user left Focus before the 720p frame arrived: that switch is not a latency sample. */
export function cancelFocusSwitch(streamId: string): void {
	pending.delete(streamId);
}
