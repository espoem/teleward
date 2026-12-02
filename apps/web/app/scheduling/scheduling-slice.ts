import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type {
	BookAppointmentRequest,
	BookedAppointment,
	CalledPatient,
	FieldError,
	PatientEvent,
	PatientWaitingSnapshot,
	QueueEntry,
	StationEvent,
	StationQueueSnapshot,
} from '@teleward/scheduling-protocol';
import type { Connection } from '~/sse/sse-stream';
import type { MyAppointment } from './scheduling-client';

/** Why a booking did not go through. `slot-taken` and `rejected` are the api's answer; `unavailable` is anything else. */
export type BookingFailure = 'slot-taken' | 'rejected' | 'unavailable';

export type PatientStatus = PatientWaitingSnapshot['status'];

/** What a screen reader hears next; a new `key` is read again even when the words repeat. */
export type SchedulingAnnouncement =
	| { key: number; kind: 'booked' }
	| { key: number; kind: 'position'; position: number }
	| { key: number; kind: 'called' }
	| { key: number; kind: 'left' }
	| { key: number; kind: 'queue'; waiting: number }
	| { key: number; kind: 'calledNext'; name: string }
	| { key: number; kind: 'nobodyWaiting' }
	| { key: number; kind: 'failed' };

type NewAnnouncement = SchedulingAnnouncement extends infer A ? (A extends unknown ? Omit<A, 'key'> : never) : never;

export interface SchedulingState {
	booking: {
		phase: 'idle' | 'submitting' | 'booked' | 'failed';
		booked: BookedAppointment | undefined;
		failure: BookingFailure | undefined;
		/** The fields the api refused, by name; the form shows them next to the fields. */
		fieldErrors: FieldError[];
	};
	appointments: { phase: 'idle' | 'loading' | 'ready' | 'failed'; rows: MyAppointment[] };
	patient: {
		appointmentId: string | undefined;
		connection: Connection;
		/** Absent until the first snapshot arrived. */
		status: PatientStatus | undefined;
		position: number | undefined;
		encounterId: string | undefined;
		joining: boolean;
		/** A snapshot, the join or the stream failed in a way a retry of the same action may fix. */
		failed: boolean;
	};
	station: {
		stationId: string | undefined;
		connection: Connection;
		queue: QueueEntry[];
		loaded: boolean;
		calling: boolean;
		lastCalled: { appointmentId: string; name: string | undefined } | undefined;
		failed: boolean;
	};
	announcement: SchedulingAnnouncement | undefined;
	announcementKey: number;
}

const initialPatient: SchedulingState['patient'] = {
	appointmentId: undefined,
	connection: 'connecting',
	status: undefined,
	position: undefined,
	encounterId: undefined,
	joining: false,
	failed: false,
};
const initialStation: SchedulingState['station'] = {
	stationId: undefined,
	connection: 'connecting',
	queue: [],
	loaded: false,
	calling: false,
	lastCalled: undefined,
	failed: false,
};

const initialState: SchedulingState = {
	booking: { phase: 'idle', booked: undefined, failure: undefined, fieldErrors: [] },
	appointments: { phase: 'idle', rows: [] },
	patient: initialPatient,
	station: initialStation,
	announcement: undefined,
	announcementKey: 0,
};

function announce(state: SchedulingState, next: NewAnnouncement) {
	state.announcementKey += 1;
	state.announcement = { ...next, key: state.announcementKey } as SchedulingAnnouncement;
}

function applySnapshot(state: SchedulingState, snapshot: PatientWaitingSnapshot) {
	const { patient } = state;
	patient.failed = false;
	patient.status = snapshot.status;
	patient.position = snapshot.position;
	patient.encounterId = snapshot.encounterId;
}

function markCalled(state: SchedulingState, appointmentId: string, announceIt: boolean) {
	const { station } = state;
	if (station.lastCalled?.appointmentId === appointmentId) return;
	const name = station.queue.find((entry) => entry.appointmentId === appointmentId)?.patientName;
	station.lastCalled = { appointmentId, name };
	if (announceIt) announce(state, { kind: 'calledNext', name: name ?? '' });
}

const slice = createSlice({
	name: 'scheduling',
	initialState,
	reducers: {
		bookRequested(state, _action: PayloadAction<BookAppointmentRequest>) {
			state.booking = { phase: 'submitting', booked: undefined, failure: undefined, fieldErrors: [] };
		},
		bookSucceeded(state, action: PayloadAction<BookedAppointment>) {
			state.booking = { phase: 'booked', booked: action.payload, failure: undefined, fieldErrors: [] };
			announce(state, { kind: 'booked' });
		},
		bookFailed(state, action: PayloadAction<{ failure: BookingFailure; fieldErrors: FieldError[] }>) {
			state.booking = {
				phase: 'failed',
				booked: undefined,
				failure: action.payload.failure,
				fieldErrors: action.payload.fieldErrors,
			};
			announce(state, { kind: 'failed' });
		},
		bookingDismissed(state) {
			state.booking = initialState.booking;
		},

		appointmentsRequested(state) {
			state.appointments.phase = 'loading';
		},
		appointmentsLoaded(state, action: PayloadAction<MyAppointment[]>) {
			state.appointments = { phase: 'ready', rows: action.payload };
		},
		appointmentsFailed(state) {
			state.appointments.phase = 'failed';
		},

		patientWatchRequested(state, action: PayloadAction<{ appointmentId: string }>) {
			if (state.patient.appointmentId === action.payload.appointmentId) return;
			state.patient = { ...initialPatient, appointmentId: action.payload.appointmentId };
		},
		patientWatchStopped(state) {
			state.patient = initialPatient;
		},
		patientConnectionChanged(state, action: PayloadAction<Connection>) {
			state.patient.connection = action.payload;
		},
		patientSnapshotLoaded(state, action: PayloadAction<PatientWaitingSnapshot>) {
			applySnapshot(state, action.payload);
		},
		patientFailed(state) {
			state.patient.failed = true;
		},
		joinRequested(state, _action: PayloadAction<{ appointmentId: string }>) {
			state.patient.joining = true;
			state.patient.failed = false;
		},
		joinSucceeded(state, action: PayloadAction<PatientWaitingSnapshot>) {
			state.patient.joining = false;
			applySnapshot(state, action.payload);
			// The row of the list changes with the status.
			const row = state.appointments.rows.find((candidate) => candidate.id === action.payload.appointmentId);
			if (row) row.status = 'arrived';
			if (action.payload.position !== undefined)
				announce(state, { kind: 'position', position: action.payload.position });
		},
		joinFailed(state) {
			state.patient.joining = false;
			state.patient.failed = true;
			announce(state, { kind: 'failed' });
		},
		patientEventReceived(state, action: PayloadAction<PatientEvent>) {
			const event = action.payload;
			const { patient } = state;
			if (event.type === 'position') {
				if (patient.status === 'waiting' && patient.position === event.data.position) return;
				patient.status = 'waiting';
				patient.position = event.data.position;
				announce(state, { kind: 'position', position: event.data.position });
			} else if (event.type === 'called') {
				patient.status = 'called';
				patient.position = undefined;
				patient.encounterId = event.data.encounterId;
				announce(state, { kind: 'called' });
			} else {
				patient.status = 'left';
				patient.position = undefined;
				announce(state, { kind: 'left' });
			}
		},

		stationWatchRequested(state, action: PayloadAction<{ stationId: string }>) {
			if (state.station.stationId === action.payload.stationId) return;
			state.station = { ...initialStation, stationId: action.payload.stationId };
		},
		stationWatchStopped(state) {
			state.station = initialStation;
		},
		stationConnectionChanged(state, action: PayloadAction<Connection>) {
			state.station.connection = action.payload;
		},
		stationSnapshotLoaded(state, action: PayloadAction<StationQueueSnapshot>) {
			state.station.queue = action.payload.queue;
			state.station.loaded = true;
			state.station.failed = false;
		},
		stationFailed(state) {
			state.station.failed = true;
		},
		stationEventReceived(state, action: PayloadAction<StationEvent>) {
			const event = action.payload;
			if (event.type === 'queue') {
				const changed = event.data.queue.length !== state.station.queue.length;
				state.station.queue = event.data.queue;
				state.station.loaded = true;
				if (changed) announce(state, { kind: 'queue', waiting: event.data.queue.length });
			} else if (event.type === 'called') {
				markCalled(state, event.data.appointmentId, false);
			}
		},
		callNextRequested(state, _action: PayloadAction<{ stationId: string }>) {
			state.station.calling = true;
			state.station.failed = false;
		},
		callNextSucceeded(state, action: PayloadAction<CalledPatient | undefined>) {
			state.station.calling = false;
			if (!action.payload) {
				announce(state, { kind: 'nobodyWaiting' });
				return;
			}
			markCalled(state, action.payload.appointmentId, true);
		},
		callNextFailed(state) {
			state.station.calling = false;
			state.station.failed = true;
			announce(state, { kind: 'failed' });
		},
	},
});

export const {
	bookRequested,
	bookSucceeded,
	bookFailed,
	bookingDismissed,
	appointmentsRequested,
	appointmentsLoaded,
	appointmentsFailed,
	patientWatchRequested,
	patientWatchStopped,
	patientConnectionChanged,
	patientSnapshotLoaded,
	patientFailed,
	joinRequested,
	joinSucceeded,
	joinFailed,
	patientEventReceived,
	stationWatchRequested,
	stationWatchStopped,
	stationConnectionChanged,
	stationSnapshotLoaded,
	stationFailed,
	stationEventReceived,
	callNextRequested,
	callNextSucceeded,
	callNextFailed,
} = slice.actions;
export const schedulingReducer = slice.reducer;
