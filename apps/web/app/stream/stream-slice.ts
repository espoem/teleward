import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { DEFAULT_RENDITION, type Rendition } from '@teleward/media-protocol';

/**
 * Where a Stream is in its life, as the tile shows it. `buffering` is the first connection and a stall,
 * `reconnecting` is a lost connection that is being retried, `offline` means the gateway has no producer,
 * `unauthorized` means the gateway rejected the viewer token (401/403) and retrying stopped.
 */
export type StreamStatus = 'buffering' | 'live' | 'reconnecting' | 'offline' | 'unauthorized';

export interface StreamState {
	status: StreamStatus;
	/** Consecutive failed connections; 0 while the Stream is healthy. */
	attempt: number;
}

/** One watched feed: one Rendition of one Bed's Stream. Warm 360p for every Bed; 720p for a Bed in Focus. */
export interface FeedRef {
	streamId: string;
	rendition: Rendition;
}

/** The key a feed has in the store and in the video registry. A 360p feed keeps the bare Stream id. */
export const feedKey = ({ streamId, rendition }: FeedRef): string =>
	rendition === DEFAULT_RENDITION ? streamId : `${streamId}/${rendition}`;

/** Action payloads name the Rendition; leaving it out means the 360p grid feed. */
const feedOf = ({ streamId, rendition = DEFAULT_RENDITION }: { streamId: string; rendition?: Rendition }): FeedRef => ({
	streamId,
	rendition,
});

const newStream = (): StreamState => ({ status: 'buffering', attempt: 0 });
/** What a tile shows for a Stream nobody watches yet. Frozen, and never stored in state. */
const UNWATCHED: StreamState = Object.freeze(newStream());

const slice = createSlice({
	name: 'streams',
	initialState: {} as Record<string, StreamState>,
	reducers: {
		watchRequested: {
			reducer(state, action: PayloadAction<FeedRef>) {
				// A second request for a feed that is already watched must not reset it to buffering.
				state[feedKey(action.payload)] ??= newStream();
			},
			prepare: (feed: { streamId: string; rendition?: Rendition }) => ({ payload: feedOf(feed) }),
		},
		watchStopped: {
			reducer(state, action: PayloadAction<FeedRef>) {
				delete state[feedKey(action.payload)];
			},
			prepare: (feed: { streamId: string; rendition?: Rendition }) => ({ payload: feedOf(feed) }),
		},
		statusChanged: {
			reducer(state, action: PayloadAction<FeedRef & { status: StreamStatus; attempt: number }>) {
				const { status, attempt } = action.payload;
				const key = feedKey(action.payload);
				// A feed that is no longer watched must not come back because a late saga step reported.
				if (state[key]) state[key] = { status, attempt };
			},
			prepare: (report: { streamId: string; rendition?: Rendition; status: StreamStatus; attempt: number }) => ({
				payload: { ...feedOf(report), status: report.status, attempt: report.attempt },
			}),
		},
	},
});

export const { watchRequested, watchStopped, statusChanged } = slice.actions;
export const streamsReducer = slice.reducer;

export const selectStream = (
	state: { streams: Record<string, StreamState> },
	streamId: string,
	rendition: Rendition = DEFAULT_RENDITION,
): StreamState => state.streams[feedKey({ streamId, rendition })] ?? UNWATCHED;
