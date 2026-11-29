import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

/**
 * Where a Stream is in its life, as the tile shows it. `buffering` is the first connection and a stall,
 * `reconnecting` is a lost connection that is being retried, `offline` means the gateway has no producer.
 */
export type StreamStatus = 'buffering' | 'live' | 'reconnecting' | 'offline';

export interface StreamState {
	status: StreamStatus;
	/** Consecutive failed connections; 0 while the Stream is healthy. */
	attempt: number;
}

const newStream = (): StreamState => ({ status: 'buffering', attempt: 0 });
/** What a tile shows for a Stream nobody watches yet. Frozen, and never stored in state. */
const UNWATCHED: StreamState = Object.freeze(newStream());

const slice = createSlice({
	name: 'streams',
	initialState: {} as Record<string, StreamState>,
	reducers: {
		watchRequested(state, action: PayloadAction<{ streamId: string }>) {
			// A second request for a Stream that is already watched must not reset it to buffering.
			state[action.payload.streamId] ??= newStream();
		},
		watchStopped(state, action: PayloadAction<{ streamId: string }>) {
			delete state[action.payload.streamId];
		},
		statusChanged(state, action: PayloadAction<{ streamId: string; status: StreamStatus; attempt: number }>) {
			const { streamId, status, attempt } = action.payload;
			// A Stream that is no longer watched must not come back because a late saga step reported.
			if (state[streamId]) state[streamId] = { status, attempt };
		},
	},
});

export const { watchRequested, watchStopped, statusChanged } = slice.actions;
export const streamsReducer = slice.reducer;

export const selectStream = (state: { streams: Record<string, StreamState> }, streamId: string): StreamState =>
	state.streams[streamId] ?? UNWATCHED;
