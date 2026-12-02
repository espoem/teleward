import { decodeWardEvent, parseEventId, RESET_EVENT, wardEventsPath } from '@teleward/monitoring-protocol';
import { ExponentialBackoff } from 'cockatiel';
import { createParser } from 'eventsource-parser';
import { buffers, eventChannel, type EventChannel } from 'redux-saga';
import { call, delay, put, race, take, takeEvery } from 'redux-saga/effects';
import { getSession } from '~/auth';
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

export interface MonitoringDeps {
	/** Origin of the api, or '' for the page's own origin (the load balancer and the dev proxy route to it). */
	apiBase: () => string;
	/** The signed-in user's access token, or undefined when nobody is signed in. */
	accessToken: () => string | undefined;
	/** Reconnect delays in milliseconds: the first and the largest. */
	backoff: { initialDelay: number; maxDelay: number };
	/** Longest wait for a GraphQL answer in milliseconds; the default of `persistedRequest` when absent. */
	requestTimeoutMs?: number;
}

export const defaultMonitoringDeps: MonitoringDeps = {
	apiBase: () => '',
	accessToken: () => getSession()?.accessToken,
	backoff: { initialDelay: 500, maxDelay: 15_000 },
};

type StreamMessage =
	| { kind: 'open' }
	| { kind: 'event'; id: string | undefined; event: string | undefined; data: string }
	/** `status` is the HTTP status of a refused connection; absent when an open stream ended. */
	| { kind: 'closed'; status?: number };

/**
 * Opens the SSE stream with fetch, so the access token travels in the Authorization header and never in the URL
 * (the native EventSource cannot set headers). `eventsource-parser` frames the bytes. `Last-Event-ID` resumes where
 * the last session stopped. The channel ends after `closed`.
 */
function openStream(
	deps: MonitoringDeps,
	stationId: string,
	token: string,
	lastEventId: number | undefined,
): EventChannel<StreamMessage> {
	return eventChannel<StreamMessage>((emit) => {
		const controller = new AbortController();
		void (async () => {
			try {
				const response = await fetch(`${deps.apiBase()}${wardEventsPath(stationId)}`, {
					headers: {
						authorization: `Bearer ${token}`,
						accept: 'text/event-stream',
						...(lastEventId === undefined ? {} : { 'last-event-id': String(lastEventId) }),
					},
					signal: controller.signal,
				});
				if (!response.ok || !response.body) {
					emit({ kind: 'closed', status: response.status });
					return;
				}
				emit({ kind: 'open' });
				const parser = createParser({
					onEvent: ({ id, event, data }) => emit({ kind: 'event', id, event, data }),
				});
				const decoder = new TextDecoder();
				for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
					parser.feed(decoder.decode(chunk, { stream: true }));
				}
				emit({ kind: 'closed' });
			} catch {
				if (!controller.signal.aborted) emit({ kind: 'closed' });
			}
		})();
		return () => controller.abort();
		// Expanding buffer: events that arrive while the saga loads Alerts must wait, not be dropped.
	}, buffers.expanding());
}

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
function* session(
	deps: MonitoringDeps,
	stationId: string,
	token: string,
	progress: { lastSeq: number | undefined; opened: boolean },
) {
	const channel: EventChannel<StreamMessage> = yield call(openStream, deps, stationId, token, progress.lastSeq);
	try {
		while (true) {
			const message: StreamMessage = yield take(channel);
			if (message.kind === 'closed') return message.status === 401 || message.status === 403 ? 'refused' : 'ended';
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

/** Keeps one Station's stream open until the saga is cancelled: connect, read, and on loss retry with backoff. */
function* keepSubscribed(deps: MonitoringDeps, stationId: string) {
	const retry = new ExponentialBackoff(deps.backoff);
	let backoff = retry.next();
	const progress: { lastSeq: number | undefined; opened: boolean } = { lastSeq: undefined, opened: false };
	let attempt = 0;
	while (true) {
		const token = deps.accessToken();
		if (!token) {
			yield put(connectionChanged('offline'));
			return;
		}
		yield put(connectionChanged(attempt === 0 ? 'connecting' : 'reconnecting'));
		progress.opened = false;
		let outcome: 'refused' | 'ended' = 'ended';
		try {
			outcome = yield call(session, deps, stationId, token, progress);
		} catch (error) {
			console.error('The Alert stream failed; reconnecting.', error);
		}
		if (outcome === 'refused') {
			yield put(connectionChanged('offline'));
			return;
		}
		if (progress.opened) {
			attempt = 0;
			backoff = retry.next();
		}
		attempt += 1;
		yield put(connectionChanged('reconnecting'));
		yield delay(backoff.duration);
		backoff = backoff.next(undefined);
	}
}

function* acknowledge(deps: MonitoringDeps, action: ReturnType<typeof acknowledgeRequested>) {
	const { id } = action.payload;
	const token = deps.accessToken();
	try {
		if (!token) throw new Error('not signed in');
		const result: Awaited<ReturnType<typeof acknowledgeAlert>> = yield call(
			acknowledgeAlert,
			deps.apiBase(),
			token,
			id,
			deps.requestTimeoutMs,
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
				subscribed: call(keepSubscribed, deps, stationId),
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
