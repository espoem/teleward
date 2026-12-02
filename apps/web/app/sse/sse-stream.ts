import { ExponentialBackoff } from 'cockatiel';
import { createParser } from 'eventsource-parser';
import { buffers, eventChannel, type EventChannel } from 'redux-saga';
import { call, delay, put } from 'redux-saga/effects';

/** Where a live connection is, as a page shows it. `offline` means the sign-in is gone: nothing retries. */
export type Connection = 'connecting' | 'live' | 'reconnecting' | 'offline';

export interface StreamDeps {
	/** Origin of the api, or '' for the page's own origin (the load balancer and the dev proxy route to it). */
	apiBase: () => string;
	/** The signed-in user's access token, or undefined when nobody is signed in. */
	accessToken: () => string | undefined;
	/** Reconnect delays in milliseconds: the first and the largest. */
	backoff: { initialDelay: number; maxDelay: number };
}

export type StreamMessage =
	| { kind: 'open' }
	| { kind: 'event'; id: string | undefined; event: string | undefined; data: string }
	/** `status` is the HTTP status of a refused connection; absent when an open stream ended. */
	| { kind: 'closed'; status?: number };

/**
 * Opens an SSE stream with fetch, so the access token travels in the Authorization header and never in the URL
 * (the native EventSource cannot set headers). `eventsource-parser` frames the bytes. `Last-Event-ID` resumes where
 * the last session stopped. The channel ends after `closed`.
 */
export function openStream(
	base: string,
	path: string,
	token: string,
	lastEventId: number | undefined,
): EventChannel<StreamMessage> {
	return eventChannel<StreamMessage>((emit) => {
		const controller = new AbortController();
		void (async () => {
			try {
				const response = await fetch(`${base}${path}`, {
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
		// Expanding buffer: events that arrive while the saga loads a snapshot must wait, not be dropped.
	}, buffers.expanding());
}

/** What a session keeps across connections: the position to resume from, and whether the connection was healthy. */
export interface Progress {
	lastSeq: number | undefined;
	opened: boolean;
}

/** One connection. Resolves `refused` for a 401 or 403, which a retry cannot fix, and `ended` for anything else. */
export type Session = (token: string, progress: Progress) => Generator<unknown, 'refused' | 'ended', never>;

/**
 * Keeps one stream open until the saga is cancelled: connect, read, and on loss retry with exponential backoff.
 * `progress.lastSeq` survives a session, so the next one resumes from it; a session that opened resets the backoff.
 */
export function* keepSubscribed(
	deps: StreamDeps,
	runSession: Session,
	connectionChanged: (connection: Connection) => { type: string },
	name: string,
) {
	const retry = new ExponentialBackoff(deps.backoff);
	let backoff = retry.next();
	const progress: Progress = { lastSeq: undefined, opened: false };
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
			outcome = yield call(runSession, token, progress);
		} catch (error) {
			console.error(`The ${name} stream failed; reconnecting.`, error);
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

/** The status of a refused connection ends the session for good; any other end is retried. */
export const outcomeOf = (message: Extract<StreamMessage, { kind: 'closed' }>): 'refused' | 'ended' =>
	message.status === 401 || message.status === 403 ? 'refused' : 'ended';
