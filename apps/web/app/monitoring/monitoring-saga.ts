import { decodeWardEvent, parseEventId, RESET_EVENT, wardEventsPath } from '@teleward/monitoring-protocol';
import type { EventChannel } from 'redux-saga';
import { call, put, race, take, takeEvery } from 'redux-saga/effects';
import { getSession } from '~/auth';
import { withActionSpan } from '~/telemetry/trace';
import {
	keepSubscribed,
	openStream,
	outcomeOf,
	type Progress,
	type StreamDeps,
	type StreamMessage,
} from '~/sse/sse-stream';
import { acknowledgeAlert, fetchAlerts } from './alerts-client';
import {
	acknowledgeFailed,
	acknowledgeRequested,
	acknowledgeSucceeded,
	alertsLoaded,
	alertsLoadFailed,
	connectionChanged,
	eventReceived,
	watchRequested,
	watchStopped,
} from './monitoring-slice';

export interface MonitoringDeps extends StreamDeps {
	/** Longest wait for a GraphQL answer in milliseconds; the default of `persistedRequest` when absent. */
	requestTimeoutMs?: number;
}

export const defaultMonitoringDeps: MonitoringDeps = {
	apiBase: () => '',
	accessToken: () => getSession()?.accessToken,
	backoff: { initialDelay: 500, maxDelay: 15_000 },
};

/** Reads the Alerts over GraphQL. A failure is shown, not thrown: the stream still delivers new Alerts. */
function* loadAlerts(deps: MonitoringDeps, stationId: string, token: string) {
	try {
		const rows: Awaited<ReturnType<typeof fetchAlerts>> = yield call(
			fetchAlerts,
			deps.apiBase(),
			token,
			stationId,
			deps.requestTimeoutMs,
		);
		yield put(alertsLoaded(rows));
	} catch {
		yield put(alertsLoadFailed());
	}
}

/**
 * One connection. Returns `refused` for a 401 or 403, which a retry cannot fix, and `ended` for anything else.
 * `progress.lastSeq` survives the session, so the next one resumes from it; `progress.opened` tells the caller the
 * connection was healthy, so its backoff starts over.
 */
function* session(deps: MonitoringDeps, stationId: string, token: string, progress: Progress) {
	const channel: EventChannel<StreamMessage> = yield call(
		openStream,
		deps.apiBase(),
		wardEventsPath(stationId),
		token,
		progress.lastSeq,
	);
	try {
		while (true) {
			const message: StreamMessage = yield take(channel);
			if (message.kind === 'closed') return outcomeOf(message);
			if (message.kind === 'open') {
				progress.opened = true;
				yield put(connectionChanged('live'));
				// Loaded after the stream opened: an Alert raised in between arrives on the stream, an older one in the list.
				if (progress.lastSeq === undefined) yield call(loadAlerts, deps, stationId, token);
				continue;
			}
			if (message.event === RESET_EVENT) {
				// The server cannot replay what this client missed: resume from its position and read the Alerts again.
				const position = message.id === undefined ? undefined : parseEventId(message.id);
				if (position !== undefined) progress.lastSeq = position;
				yield call(loadAlerts, deps, stationId, token);
				continue;
			}
			const event = decodeWardEvent({
				...(message.id === undefined ? {} : { id: message.id }),
				...(message.event === undefined ? {} : { event: message.event }),
				data: message.data,
			});
			// An event at or below the last one seen is a replay overlap; skipping it keeps the list free of duplicates.
			if (!event || (progress.lastSeq !== undefined && event.seq <= progress.lastSeq)) continue;
			progress.lastSeq = event.seq;
			yield put(eventReceived(event));
		}
	} finally {
		channel.close();
	}
}

/** Keeps one Station's stream open until the saga is cancelled. */
function keepStationSubscribed(deps: MonitoringDeps, stationId: string) {
	return keepSubscribed(
		deps,
		(token, progress) => session(deps, stationId, token, progress),
		connectionChanged,
		'Alert',
	);
}

function* acknowledge(deps: MonitoringDeps, action: ReturnType<typeof acknowledgeRequested>) {
	const { id } = action.payload;
	const token = deps.accessToken();
	try {
		if (!token) throw new Error('not signed in');
		// The click is the root of one trace: the api continues it through the outbox to the notification.
		const result: Awaited<ReturnType<typeof acknowledgeAlert>> = yield call(
			withActionSpan,
			'click acknowledge-alert',
			() => acknowledgeAlert(deps.apiBase(), token, id, deps.requestTimeoutMs),
		);
		yield put(acknowledgeSucceeded(result));
	} catch {
		yield put(acknowledgeFailed({ id }));
	}
}

export function createMonitoringSaga(deps: MonitoringDeps = defaultMonitoringDeps) {
	// One watcher per Station: a second request while one runs would open a second stream and double every event.
	const watching = new Set<string>();
	function* watch(action: ReturnType<typeof watchRequested>) {
		const { stationId } = action.payload;
		if (watching.has(stationId)) return;
		watching.add(stationId);
		try {
			// Stopping the watch cancels the connection and any pending retry.
			yield race({
				subscribed: call(keepStationSubscribed, deps, stationId),
				stopped: take(watchStopped.match),
			});
		} finally {
			watching.delete(stationId);
		}
	}
	return function* monitoringSaga() {
		yield takeEvery(watchRequested.match, watch);
		yield takeEvery(acknowledgeRequested.match, acknowledge, deps);
	};
}
