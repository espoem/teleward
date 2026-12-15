import { createSelector, createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { Severity, WardEvent } from '@teleward/monitoring-protocol';
import type { Vital } from '~/shell/status-mark';
import type { AlertRow } from './alerts-client';
import type { Connection } from '~/sse/sse-stream';
import { vitalOf } from './vitals';

export type { Connection };

export interface AlertView {
	id: string;
	severity: 'warning' | 'critical';
	code: string;
	value: string;
	unit: string | null;
	createdAt: string;
	acknowledgedBy: string | null;
	acknowledgedAt: string | null;
}

interface VitalReading {
	code: string;
	value: string;
	unit: string | null;
	effectiveAt: string;
	/** Absent when no Threshold covers the vital or the value is no number. */
	severity: Severity | undefined;
}

/** What a screen reader hears next. Each has its own `key`, so a repeated message is read again. */
export type Announcement =
	| { key: number; kind: 'raised'; severity: 'warning' | 'critical'; code: string; value: string; unit: string | null }
	| { key: number; kind: 'acknowledged' }
	| { key: number; kind: 'acknowledgeFailed' };

type NewAnnouncement = Announcement extends infer A ? (A extends unknown ? Omit<A, 'key'> : never) : never;

interface MonitoringState {
	stationId: string | undefined;
	connection: Connection;
	/** The Alerts could not be loaded over GraphQL; what is shown came from the stream only. */
	alertsLoadFailed: boolean;
	alerts: Record<string, AlertView>;
	vitals: Partial<Record<Vital, VitalReading>>;
	/** Alerts whose acknowledgement is in flight. */
	pending: Record<string, true>;
	/** What a screen reader has still to hear, oldest first. The page takes one at a time and reports it spoken. */
	announcements: Announcement[];
	/** The key of the last announcement queued, so keys stay unique after the queue empties. */
	announcementKey: number;
}

const initialState: MonitoringState = {
	stationId: undefined,
	connection: 'connecting',
	alertsLoadFailed: false,
	alerts: {},
	vitals: {},
	pending: {},
	announcements: [],
	announcementKey: 0,
};

const toView = (row: AlertRow): AlertView => ({
	id: row.id,
	severity: row.severity,
	code: row.code,
	value: row.value,
	unit: row.unit,
	createdAt: row.createdAt,
	acknowledgedBy: row.acknowledgedBy,
	acknowledgedAt: row.acknowledgedAt,
});

function announce(state: MonitoringState, next: NewAnnouncement) {
	state.announcementKey += 1;
	state.announcements.push({ ...next, key: state.announcementKey } as Announcement);
}

const slice = createSlice({
	name: 'monitoring',
	initialState,
	reducers: {
		watchRequested(state, action: PayloadAction<{ stationId: string }>) {
			if (state.stationId === action.payload.stationId) return;
			Object.assign(state, initialState, { stationId: action.payload.stationId });
		},
		watchStopped() {
			return initialState;
		},
		connectionChanged(state, action: PayloadAction<Connection>) {
			state.connection = action.payload;
		},
		/** The Alerts read over GraphQL. Alerts the stream already delivered stay; a row from the list wins on state. */
		alertsLoaded(state, action: PayloadAction<AlertRow[]>) {
			state.alertsLoadFailed = false;
			for (const row of action.payload) state.alerts[row.id] = toView(row);
		},
		alertsLoadFailed(state) {
			state.alertsLoadFailed = true;
		},
		eventReceived(state, action: PayloadAction<WardEvent>) {
			const event = action.payload;
			if (event.type === 'observation') {
				const vital = vitalOf(event.data.code);
				if (vital) {
					state.vitals[vital] = {
						code: event.data.code,
						value: event.data.value,
						unit: event.data.unit,
						effectiveAt: event.data.effectiveAt,
						severity: event.data.severity,
					};
				}
			} else if (event.type === 'alert.raised') {
				const { alertId, severity, code, value, unit, createdAt } = event.data;
				// Replayed or already loaded: it is the same Alert, so it is neither added twice nor announced twice.
				if (state.alerts[alertId]) return;
				state.alerts[alertId] = {
					id: alertId,
					severity,
					code,
					value,
					unit,
					createdAt,
					acknowledgedBy: null,
					acknowledgedAt: null,
				};
				announce(state, { kind: 'raised', severity, code, value, unit });
			} else {
				const alert = state.alerts[event.data.alertId];
				if (alert && !alert.acknowledgedAt) {
					alert.acknowledgedBy = event.data.acknowledgedBy;
					alert.acknowledgedAt = event.data.acknowledgedAt;
				}
			}
		},
		acknowledgeRequested(state, action: PayloadAction<{ id: string }>) {
			state.pending[action.payload.id] = true;
		},
		acknowledgeSucceeded(state, action: PayloadAction<{ id: string; acknowledgedBy: string; acknowledgedAt: string }>) {
			const { id, acknowledgedBy, acknowledgedAt } = action.payload;
			delete state.pending[id];
			const alert = state.alerts[id];
			if (alert && !alert.acknowledgedAt) Object.assign(alert, { acknowledgedBy, acknowledgedAt });
			announce(state, { kind: 'acknowledged' });
		},
		/** The page has spoken this announcement (or given up on it): the next one may start. */
		announcementSpoken(state, action: PayloadAction<number>) {
			state.announcements = state.announcements.filter((announcement) => announcement.key !== action.payload);
		},
		acknowledgeFailed(state, action: PayloadAction<{ id: string }>) {
			delete state.pending[action.payload.id];
			announce(state, { kind: 'acknowledgeFailed' });
		},
	},
});

export const {
	watchRequested,
	watchStopped,
	connectionChanged,
	alertsLoaded,
	alertsLoadFailed,
	eventReceived,
	acknowledgeRequested,
	acknowledgeSucceeded,
	acknowledgeFailed,
	announcementSpoken,
} = slice.actions;
export const monitoringReducer = slice.reducer;

type State = { monitoring: MonitoringState };

/** Newest first. Alert ids are uuidv7, so id order is creation order. */
export const selectAlerts = createSelector(
	(state: State) => state.monitoring.alerts,
	(alerts): AlertView[] => Object.values(alerts).toSorted((a, b) => (a.id < b.id ? 1 : -1)),
);
export const selectOpenAlertCount = (state: State): number =>
	Object.values(state.monitoring.alerts).filter((alert) => !alert.acknowledgedAt).length;

/** Unacknowledged Critical alerts, newest first — always surfaced in the persistent top strip (V1-B invariant). */
export const selectOpenCriticalAlerts = createSelector(selectAlerts, (alerts): AlertView[] =>
	alerts.filter((alert) => alert.acknowledgedAt === null && alert.severity === 'critical'),
);
