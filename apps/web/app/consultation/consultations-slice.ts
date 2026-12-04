import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { StationConsultation } from '@teleward/scheduling-protocol';

/** The in-progress consultations of the Station the grid shows, one patient webcam tile each. */
export interface ConsultationsState {
	stationId: string | undefined;
	items: StationConsultation[];
	/** The last poll failed; the list still shows what the previous one returned, so a tile does not vanish on a blip. */
	failed: boolean;
}

const initialState: ConsultationsState = { stationId: undefined, items: [], failed: false };

const slice = createSlice({
	name: 'consultations',
	initialState,
	reducers: {
		watchRequested(state, action: PayloadAction<{ stationId: string }>) {
			state.stationId = action.payload.stationId;
			state.items = [];
			state.failed = false;
		},
		watchStopped(state) {
			state.stationId = undefined;
			state.items = [];
			state.failed = false;
		},
		loaded(state, action: PayloadAction<StationConsultation[]>) {
			state.items = action.payload;
			state.failed = false;
		},
		failed(state) {
			state.failed = true;
		},
	},
});

export const { watchRequested: consultationsWatchRequested, watchStopped: consultationsWatchStopped } = slice.actions;
export const { loaded: consultationsLoaded, failed: consultationsFailed } = slice.actions;
export const consultationsReducer = slice.reducer;
