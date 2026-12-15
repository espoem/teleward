import {
	BEARER_SUBPROTOCOL_PREFIX,
	decodeViewerMessage,
	viewerPathOf,
	VIEWER_SUBPROTOCOL,
	type ViewerMessage,
} from '@teleward/media-protocol';
import type { Action } from '@reduxjs/toolkit';
import { ExponentialBackoff } from 'cockatiel';
import { eventChannel, type EventChannel } from 'redux-saga';
import { call, delay, put, race, take, takeEvery } from 'redux-saga/effects';
import { getSession } from '~/auth';
import { startConnectionTrace } from '~/telemetry/trace';
import { mediaGatewayUrl } from './media-config';
import { createMsePlayer, type CreatePlayer, type Player, type PlayerEvent } from './mse-player';
import { feedKey, statusChanged, watchRequested, watchStopped, type FeedRef, type StreamStatus } from './stream-slice';
import { videoOf } from './video-registry';

export interface StreamDeps {
	gatewayUrl: () => string;
	/** The signed-in user's access token, or undefined when nobody is signed in. */
	accessToken: () => string | undefined;
	createPlayer: CreatePlayer;
	/** Reconnect delays in milliseconds: the first and the largest. */
	backoff: { initialDelay: number; maxDelay: number };
	/** A session that played at least this long (milliseconds) was healthy: only then does the backoff start over. */
	healthyAfterMs: number;
}

export const defaultStreamDeps: StreamDeps = {
	gatewayUrl: mediaGatewayUrl,
	accessToken: () => getSession()?.accessToken,
	createPlayer: createMsePlayer,
	backoff: { initialDelay: 500, maxDelay: 10_000 },
	healthyAfterMs: 5000,
};

/** WebSocket close codes that indicate auth/scope rejection (401/403/Policy Violation) and must not retry silently. */
const UNAUTHORIZED_CLOSE_CODES = new Set([1008, 4401, 4403]);

type SocketEvent =
	| { kind: 'message'; message: ViewerMessage }
	| { kind: 'media'; bytes: Uint8Array }
	| { kind: 'player'; event: PlayerEvent }
	| { kind: 'closed'; code: number };

/**
 * Opens the viewer WebSocket. The access token travels as a subprotocol, not in the URL, so it never reaches a
 * log or a history entry. The channel ends after `closed`.
 */
function connect(
	deps: StreamDeps,
	{ streamId, rendition }: FeedRef,
	token: string,
	player: Player,
): EventChannel<SocketEvent> {
	return eventChannel<SocketEvent>((emit) => {
		const url = new URL(viewerPathOf(streamId, rendition), deps.gatewayUrl());
		const connection = startConnectionTrace('stream.viewer');
		const socket = new WebSocket(url, [
			VIEWER_SUBPROTOCOL,
			`${BEARER_SUBPROTOCOL_PREFIX}${token}`,
			...connection.subprotocols,
		]);
		socket.binaryType = 'arraybuffer';
		socket.addEventListener('message', ({ data }: MessageEvent<string | ArrayBuffer>) => {
			if (typeof data !== 'string') return emit({ kind: 'media', bytes: new Uint8Array(data) });
			const message = decodeViewerMessage(data);
			if (message) emit({ kind: 'message', message });
		});
		socket.addEventListener('close', (event: CloseEvent) => {
			connection.end();
			emit({ kind: 'closed', code: event.code });
		});
		const unsubscribe = player.subscribe((event) => emit({ kind: 'player', event }));
		return () => {
			unsubscribe();
			socket.close();
			connection.end();
		};
	});
}

/**
 * One connection to the gateway for one Stream. Sets `outcome.playedAt` when the Stream first plays, so the caller
 * knows how long the connection was healthy even when the session ends with an error.
 */
function* viewSession(
	deps: StreamDeps,
	feed: FeedRef,
	token: string,
	video: HTMLVideoElement,
	attempt: number,
	outcome: { playedAt?: number; unauthorized?: boolean },
) {
	const report = (status: StreamStatus) => put(statusChanged({ ...feed, status, attempt }));
	let player: Player | undefined;
	let channel: EventChannel<SocketEvent> | undefined;
	try {
		// Inside the try, so a player that was created is destroyed even when connecting throws.
		player = deps.createPlayer(video);
		channel = yield call(connect, deps, feed, token, player);
		while (true) {
			const event: SocketEvent = yield take(channel!);
			if (event.kind === 'closed') {
				if (UNAUTHORIZED_CLOSE_CODES.has(event.code)) outcome.unauthorized = true;
				return;
			}
			if (event.kind === 'media') player.append(event.bytes);
			else if (event.kind === 'message' && event.message.type === 'stream') {
				player.reset(event.message.codec);
				yield report('buffering');
			} else if (event.kind === 'message') yield report('offline');
			else if (event.event === 'playing') {
				outcome.playedAt ??= Date.now();
				yield report('live');
			} else if (event.event === 'waiting') yield report('buffering');
			// The buffer cannot take more video: end the session so the loop reconnects at the live edge.
			else if (event.event === 'failed') return;
			else yield report('offline');
		}
	} finally {
		channel?.close();
		player?.destroy();
	}
}

/** Keeps one Stream playing until the saga is cancelled: connect, play, and on loss retry with backoff. */
function* keepStreamPlaying(deps: StreamDeps, feed: FeedRef) {
	const retry = new ExponentialBackoff(deps.backoff);
	let backoff = retry.next();
	let attempt = 0;
	yield put(statusChanged({ ...feed, status: 'buffering', attempt }));
	while (true) {
		const token = deps.accessToken();
		const video = videoOf(feed.streamId, feed.rendition);
		if (!token || !video) {
			yield put(statusChanged({ ...feed, status: 'offline', attempt }));
			return;
		}
		// A failure inside one session (a rejected append, a player that cannot be created) ends that session only.
		// The loop below still backs off and reconnects. Cancelling the watch is not an exception and passes through.
		const outcome: { playedAt?: number; unauthorized?: boolean } = {};
		try {
			yield call(viewSession, deps, feed, token, video, attempt, outcome);
		} catch (error) {
			console.error('The Stream session failed; reconnecting.', error);
		}
		if (outcome.unauthorized) {
			yield put(statusChanged({ ...feed, status: 'unauthorized', attempt }));
			return;
		}
		// A Stream that played for a while before its session failed was healthy, so the backoff starts over. One that
		// plays a moment and fails again (a cached GOP that decodes once and then errors) keeps backing off.
		if (outcome.playedAt !== undefined && Date.now() - outcome.playedAt >= deps.healthyAfterMs) {
			attempt = 0;
			backoff = retry.next();
		}
		attempt += 1;
		yield put(statusChanged({ ...feed, status: 'reconnecting', attempt }));
		yield delay(backoff.duration);
		backoff = backoff.next(undefined);
	}
}

export function createStreamSaga(deps: StreamDeps = defaultStreamDeps) {
	// One watcher per feed (a Rendition of a Stream): a second request while one runs would open a second socket and
	// player on one element. The 360p and the 720p feed of one Bed are two feeds with two elements.
	const watching = new Set<string>();
	function* watch(action: ReturnType<typeof watchRequested>) {
		const feed = action.payload;
		const key = feedKey(feed);
		if (watching.has(key)) return;
		watching.add(key);
		try {
			// Stopping the watch cancels the connection, the player and any pending retry.
			yield race({
				playing: call(keepStreamPlaying, deps, feed),
				stopped: take((candidate: Action) => watchStopped.match(candidate) && feedKey(candidate.payload) === key),
			});
		} finally {
			watching.delete(key);
		}
	}
	return function* streamSaga() {
		yield takeEvery(watchRequested.match, watch);
	};
}
