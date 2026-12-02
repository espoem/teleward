import {
	appointmentWaitingRoomEventsPath,
	decodePatientEvent,
	decodeStationEvent,
	RESET_EVENT,
	stationWaitingRoomEventsPath,
	type PatientEvent,
	type StationEvent,
} from '@teleward/scheduling-protocol';
import { parseEventId } from '@teleward/monitoring-protocol';
import type { EventChannel } from 'redux-saga';
import { call, put, race, take, takeEvery } from 'redux-saga/effects';
import { getSession } from '~/auth';
import {
	keepSubscribed,
	openStream,
	outcomeOf,
	type Connection,
	type Progress,
	type StreamDeps,
	type StreamMessage,
} from '~/sse/sse-stream';
import {
	ApiRefusal,
	bookAppointment,
	callNext,
	fetchMyAppointments,
	fetchPatientSnapshot,
	fetchStationSnapshot,
	joinWaitingRoom,
} from './scheduling-client';
import {
	appointmentsFailed,
	appointmentsLoaded,
	appointmentsRequested,
	bookFailed,
	bookRequested,
	bookSucceeded,
	callNextFailed,
	callNextRequested,
	callNextSucceeded,
	joinFailed,
	joinRequested,
	joinSucceeded,
	patientConnectionChanged,
	patientEventReceived,
	patientFailed,
	patientSnapshotLoaded,
	patientWatchRequested,
	patientWatchStopped,
	stationConnectionChanged,
	stationEventReceived,
	stationFailed,
	stationSnapshotLoaded,
	stationWatchRequested,
	stationWatchStopped,
} from './scheduling-slice';

export interface SchedulingDeps extends StreamDeps {
	/** Longest wait for one request in milliseconds; the default of the client when absent. */
	requestTimeoutMs?: number;
}

export const defaultSchedulingDeps: SchedulingDeps = {
	apiBase: () => '',
	accessToken: () => getSession()?.accessToken,
	backoff: { initialDelay: 500, maxDelay: 15_000 },
};

/** One WaitingRoom stream: where it is, how its messages are read, and how the state it continues is loaded. */
interface Feed<Event extends { seq: number }> {
	path: string;
	decode: (message: { id?: string; event?: string; data: string }) => Event | undefined;
	toAction: (event: Event) => { type: string };
	connectionChanged: (connection: Connection) => { type: string };
	/** Loads the state the stream continues and resolves with the log position it was read at (undefined on failure). */
	loadSnapshot: (token: string) => Generator<unknown, number | undefined, never>;
}

/**
 * One connection of a WaitingRoom stream. The snapshot is read after the stream opened, and its log position seeds
 * `lastSeq`: an event of the stream at or below it is older than what the snapshot shows (a replay overlap) and is
 * skipped, anything above it is applied. A reconnect resumes with `Last-Event-ID`; a `reset` (the log cannot replay
 * what was missed) loads the snapshot again.
 */
function* session<Event extends { seq: number }>(
	deps: SchedulingDeps,
	feed: Feed<Event>,
	token: string,
	progress: Progress,
) {
	const channel: EventChannel<StreamMessage> = yield call(
		openStream,
		deps.apiBase(),
		feed.path,
		token,
		progress.lastSeq,
	);
	try {
		while (true) {
			const message: StreamMessage = yield take(channel);
			if (message.kind === 'closed') return outcomeOf(message);
			if (message.kind === 'open') {
				progress.opened = true;
				yield put(feed.connectionChanged('live'));
				if (progress.lastSeq === undefined) progress.lastSeq = yield call(feed.loadSnapshot, token);
				continue;
			}
			if (message.event === RESET_EVENT) {
				const position = message.id === undefined ? undefined : parseEventId(message.id);
				const loaded: number | undefined = yield call(feed.loadSnapshot, token);
				progress.lastSeq = Math.max(loaded ?? 0, position ?? 0);
				continue;
			}
			const event = feed.decode({
				...(message.id === undefined ? {} : { id: message.id }),
				...(message.event === undefined ? {} : { event: message.event }),
				data: message.data,
			});
			if (!event || (progress.lastSeq !== undefined && event.seq <= progress.lastSeq)) continue;
			progress.lastSeq = event.seq;
			yield put(feed.toAction(event));
		}
	} finally {
		channel.close();
	}
}

function follow<Event extends { seq: number }>(deps: SchedulingDeps, feed: Feed<Event>, name: string) {
	return keepSubscribed(deps, (token, progress) => session(deps, feed, token, progress), feed.connectionChanged, name);
}

function* loadPatientSnapshot(deps: SchedulingDeps, appointmentId: string, token: string) {
	try {
		const snapshot: Awaited<ReturnType<typeof fetchPatientSnapshot>> = yield call(
			fetchPatientSnapshot,
			deps.apiBase(),
			token,
			appointmentId,
			deps.requestTimeoutMs,
		);
		yield put(patientSnapshotLoaded(snapshot));
		return snapshot.seq;
	} catch {
		yield put(patientFailed());
		return undefined;
	}
}

function* loadStationSnapshot(deps: SchedulingDeps, stationId: string, token: string) {
	try {
		const snapshot: Awaited<ReturnType<typeof fetchStationSnapshot>> = yield call(
			fetchStationSnapshot,
			deps.apiBase(),
			token,
			stationId,
			deps.requestTimeoutMs,
		);
		yield put(stationSnapshotLoaded(snapshot));
		return snapshot.seq;
	} catch {
		yield put(stationFailed());
		return undefined;
	}
}

/** The refusal of a failed call, or undefined for anything else (a timeout, a network error, a bad answer). */
const refusalOf = (error: unknown): ApiRefusal | undefined => (error instanceof ApiRefusal ? error : undefined);

function* book(deps: SchedulingDeps, action: ReturnType<typeof bookRequested>) {
	const token = deps.accessToken();
	try {
		if (!token) throw new Error('not signed in');
		const booked: Awaited<ReturnType<typeof bookAppointment>> = yield call(
			bookAppointment,
			deps.apiBase(),
			token,
			action.payload,
			deps.requestTimeoutMs,
		);
		yield put(bookSucceeded(booked));
		yield put(appointmentsRequested());
	} catch (error) {
		const refusal = refusalOf(error);
		const failure = refusal?.status === 409 ? 'slot-taken' : refusal?.status === 400 ? 'rejected' : 'unavailable';
		yield put(bookFailed({ failure, fieldErrors: refusal?.fieldErrors ?? [] }));
	}
}

function* loadAppointments(deps: SchedulingDeps) {
	const token = deps.accessToken();
	try {
		if (!token) throw new Error('not signed in');
		const rows: Awaited<ReturnType<typeof fetchMyAppointments>> = yield call(
			fetchMyAppointments,
			deps.apiBase(),
			token,
			deps.requestTimeoutMs,
		);
		yield put(appointmentsLoaded(rows));
	} catch {
		yield put(appointmentsFailed());
	}
}

function* join(deps: SchedulingDeps, action: ReturnType<typeof joinRequested>) {
	const token = deps.accessToken();
	try {
		if (!token) throw new Error('not signed in');
		const joined: Awaited<ReturnType<typeof joinWaitingRoom>> = yield call(
			joinWaitingRoom,
			deps.apiBase(),
			token,
			action.payload.appointmentId,
			deps.requestTimeoutMs,
		);
		yield put(joinSucceeded(joined));
	} catch {
		yield put(joinFailed());
	}
}

function* callNextPatient(deps: SchedulingDeps, action: ReturnType<typeof callNextRequested>) {
	const token = deps.accessToken();
	try {
		if (!token) throw new Error('not signed in');
		const called: Awaited<ReturnType<typeof callNext>> = yield call(
			callNext,
			deps.apiBase(),
			token,
			action.payload.stationId,
			deps.requestTimeoutMs,
		);
		yield put(callNextSucceeded(called));
	} catch {
		yield put(callNextFailed());
	}
}

export function createSchedulingSaga(deps: SchedulingDeps = defaultSchedulingDeps) {
	// One watcher per target: a second request while one runs would open a second stream and double every event.
	const patientWatching = new Set<string>();
	const stationWatching = new Set<string>();

	function* watchPatient(action: ReturnType<typeof patientWatchRequested>) {
		const { appointmentId } = action.payload;
		if (patientWatching.has(appointmentId)) return;
		patientWatching.add(appointmentId);
		try {
			yield race({
				subscribed: call(follow<PatientEvent>, deps, patientFeed(deps, appointmentId), 'WaitingRoom position'),
				stopped: take(patientWatchStopped.match),
			});
		} finally {
			patientWatching.delete(appointmentId);
		}
	}

	function* watchStation(action: ReturnType<typeof stationWatchRequested>) {
		const { stationId } = action.payload;
		if (stationWatching.has(stationId)) return;
		stationWatching.add(stationId);
		try {
			yield race({
				subscribed: call(follow<StationEvent>, deps, stationFeed(deps, stationId), 'WaitingRoom queue'),
				stopped: take(stationWatchStopped.match),
			});
		} finally {
			stationWatching.delete(stationId);
		}
	}

	return function* schedulingSaga() {
		yield takeEvery(bookRequested.match, book, deps);
		yield takeEvery(appointmentsRequested.match, loadAppointments, deps);
		yield takeEvery(joinRequested.match, join, deps);
		yield takeEvery(callNextRequested.match, callNextPatient, deps);
		yield takeEvery(patientWatchRequested.match, watchPatient);
		yield takeEvery(stationWatchRequested.match, watchStation);
	};
}

const patientFeed = (deps: SchedulingDeps, appointmentId: string) =>
	({
		path: appointmentWaitingRoomEventsPath(appointmentId),
		decode: decodePatientEvent,
		toAction: patientEventReceived,
		connectionChanged: patientConnectionChanged,
		loadSnapshot: (token: string) => loadPatientSnapshot(deps, appointmentId, token),
	}) satisfies Feed<PatientEvent>;

const stationFeed = (deps: SchedulingDeps, stationId: string) =>
	({
		path: stationWaitingRoomEventsPath(stationId),
		decode: decodeStationEvent,
		toAction: stationEventReceived,
		connectionChanged: stationConnectionChanged,
		loadSnapshot: (token: string) => loadStationSnapshot(deps, stationId, token),
	}) satisfies Feed<StationEvent>;
