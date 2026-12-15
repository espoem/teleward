import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type { AccessTokenVerifier } from '@teleward/identity';
import {
	CLOSE_CONSULTATION_ENDED,
	CLOSE_SESSION_EXPIRED,
	CLOSE_UPLOAD_REPLACED,
	parseConsultationPath,
	parseStreamPath,
	PATIENT_STREAM_PREFIX,
	UPLOAD_SUBPROTOCOL,
	VIEWER_SUBPROTOCOL,
	type EncounterId,
	type Rendition,
	type StreamId,
} from '@teleward/media-protocol';
import { startConnectionSpan } from '@teleward/runtime/trace';
import type { Logger } from 'pino';
import { RateLimiterMemory } from 'rate-limiter-flexible';
import { WebSocket, WebSocketServer } from 'ws';
import type { GatewayConfig } from './config.js';
import type { ConsultationAuthorizer } from './consultation-access.js';
import { bearerTokenOf, isProducer, traceparentOf } from './credentials.js';
import { Fmp4FormatError, Fmp4Splitter } from './fmp4.js';
import { LiveStream } from './stream.js';
import { serveUpload, type SpawnTranscoder, type UploadHandle } from './upload.js';

/** The SMART scope a viewer's access token must carry; the same one the api asks of a clinician. */
const VIEWER_SCOPE = 'user/*.read';

/** A producer sends ffmpeg's stdout in chunks of at most a few tens of kilobytes. */
const MAX_PRODUCER_MESSAGE_BYTES = 1024 * 1024;
/** Viewers send nothing, so any real payload is a protocol violation. */
const MAX_VIEWER_MESSAGE_BYTES = 128;
const SHUTDOWN_GRACE_MS = 1000;

const CLOSE_GOING_AWAY = 1001;
const CLOSE_UNSUPPORTED_DATA = 1003;
const CLOSE_INVALID_DATA = 1007;
const CLOSE_POLICY_VIOLATION = 1008;
const CLOSE_TRY_AGAIN_LATER = 1013;
/** Consecutive failed asks of the api before an open consultation socket is closed: a blip must not end a call. */
const MAX_CONSULTATION_CHECK_FAILURES = 3;

export interface GatewayOptions {
	config: Pick<
		GatewayConfig,
		| 'ingestToken'
		| 'pingIntervalMs'
		| 'maxViewers'
		| 'maxViewerBufferedBytes'
		| 'upgradesPerMinute'
		| 'trustProxyHops'
		| 'consultationCheckMs'
		| 'maxUploads'
		| 'maxUploadChunkBytes'
		| 'maxUploadBytesPerSecond'
		| 'uploadFirstBytesMs'
		| 'uploadCloseGraceMs'
		| 'uploadMaxFragmentsPerSecond'
		| 'uploadMaxSeconds'
		| 'transcoderShutdownMs'
		| 'uploadFirstFragmentMs'
		| 'uploadStallMs'
	>;
	verifyAccessToken: AccessTokenVerifier;
	/** Asks the api who may use a consultation's webcam Stream (patient uploads, clinician of the Station watches). */
	authorizeConsultation: ConsultationAuthorizer;
	/** Starts the ffmpeg that normalises one upload. Always in the pinned container image outside tests. */
	spawnTranscoder: SpawnTranscoder;
	logger: Logger;
}

export interface Gateway {
	server: Server;
	/** Closes every socket and the HTTP server. Safe to call more than once. */
	close(): Promise<void>;
	/**
	 * False while the gateway is alive but cannot take uploads yet (the ffmpeg image is still being pulled): `/ready`
	 * answers 503 and an upload upgrade is refused with 503. `/health` stays 200, so a liveness probe does not restart it.
	 */
	setReady(ready: boolean): void;
}

const STATUS_TEXT = {
	400: 'Bad Request',
	401: 'Unauthorized',
	403: 'Forbidden',
	404: 'Not Found',
	429: 'Too Many Requests',
	500: 'Internal Server Error',
	503: 'Service Unavailable',
} as const;

/** Rejects an upgrade with a bare status line: no body, and never a reason taken from an error. */
function rejectUpgrade(socket: Duplex, status: keyof typeof STATUS_TEXT): void {
	const extra = { 401: 'WWW-Authenticate: Bearer\r\n', 429: 'Retry-After: 60\r\n' }[status as 401 | 429] ?? '';
	socket.end(`HTTP/1.1 ${status} ${STATUS_TEXT[status]}\r\n${extra}Connection: close\r\nContent-Length: 0\r\n\r\n`);
}

/**
 * The client address an upgrade is counted against. With no trusted proxy it is the socket's peer. Behind
 * `hops` proxies (the ALB is one) it is the entry `hops` places from the right of `X-Forwarded-For`, which the
 * nearest trusted proxy appended; anything a client wrote further left is ignored.
 */
export function clientAddressOf(request: IncomingMessage, trustProxyHops: number): string {
	const peer = request.socket.remoteAddress ?? 'unknown';
	if (trustProxyHops === 0) return peer;
	const header = request.headers['x-forwarded-for'];
	const hops = (typeof header === 'string' ? header : '').split(',').map((hop) => hop.trim());
	const address = hops.at(-trustProxyHops);
	return hops.length >= trustProxyHops && address ? address : peer;
}

/** The request path, or undefined when the request target is not a valid URL path. */
function pathOf(request: IncomingMessage): string | undefined {
	try {
		return new URL(request.url ?? '', 'http://gateway').pathname;
	} catch {
		return undefined;
	}
}

function answerHttp(response: ServerResponse, path: string | undefined, closing: boolean, ready: boolean): void {
	if (path === '/ready') {
		const [status, body] = closing || !ready ? [503, '{"status":"preparing"}'] : [200, '{"status":"ok"}'];
		response.writeHead(status, { 'content-type': 'application/json' }).end(body);
		return;
	}
	if (path === '/health') {
		// A draining gateway fails its health check so the load balancer stops sending it new viewers.
		const [status, body] = closing ? [503, '{"status":"closing"}'] : [200, '{"status":"ok"}'];
		response.writeHead(status, { 'content-type': 'application/json' }).end(body);
		return;
	}
	response
		.writeHead(404, { 'content-type': 'application/problem+json' })
		.end('{"type":"about:blank","title":"Not Found","status":404}');
}

const keyOf = (streamId: StreamId, rendition: Rendition) => `${streamId}/${rendition}`;

export function createGateway({
	config,
	verifyAccessToken,
	authorizeConsultation,
	spawnTranscoder,
	logger,
}: GatewayOptions): Gateway {
	// One LiveStream per Rendition of a Stream: each has its own producer, init segment and last GOP.
	const streams = new Map<string, LiveStream>();
	// A patient's webcam Stream per Encounter. A separate map from `streams`: no Bed path or producer secret can name one.
	const consultations = new Map<EncounterId, LiveStream>();
	const uploads = new Set<WebSocket>();
	const uploadHandles = new Map<WebSocket, UploadHandle>();
	const transcoders = new Set<Promise<void>>();
	let verifyingUploads = 0;
	const clients = new Map<WebSocket, { alive: boolean }>();
	let viewerCount = 0;
	let verifying = 0;
	let closing = false;
	let ready = true;
	// Counted before any token is verified, so a flood of bad upgrades costs a map lookup, not a signature check.
	const upgradeLimiter = new RateLimiterMemory({ points: config.upgradesPerMinute, duration: 60 });

	const viewerSockets = new WebSocketServer({
		noServer: true,
		maxPayload: MAX_VIEWER_MESSAGE_BYTES,
		handleProtocols: (protocols) => (protocols.has(VIEWER_SUBPROTOCOL) ? VIEWER_SUBPROTOCOL : false),
	});
	const producerSockets = new WebSocketServer({ noServer: true, maxPayload: MAX_PRODUCER_MESSAGE_BYTES });
	// A message above `maxUploadChunkBytes` closes the socket with 1009 before it is buffered whole.
	const uploadSockets = new WebSocketServer({
		noServer: true,
		maxPayload: config.maxUploadChunkBytes,
		handleProtocols: (protocols) => (protocols.has(UPLOAD_SUBPROTOCOL) ? UPLOAD_SUBPROTOCOL : false),
	});

	const streamOf = (streamId: StreamId, rendition: Rendition): LiveStream => {
		const key = keyOf(streamId, rendition);
		let stream = streams.get(key);
		if (!stream) {
			stream = new LiveStream(config.maxViewerBufferedBytes);
			streams.set(key, stream);
		}
		return stream;
	};
	const forgetIfIdle = (streamId: StreamId, rendition: Rendition) => {
		const key = keyOf(streamId, rendition);
		if (streams.get(key)?.isIdle) streams.delete(key);
	};

	/** One timer pings every socket. A socket that never answered the previous ping is dead: terminate it. */
	const pinger = setInterval(() => {
		for (const [socket, state] of clients) {
			if (!state.alive) {
				socket.terminate();
				continue;
			}
			state.alive = false;
			socket.ping();
		}
	}, config.pingIntervalMs);

	const track = (socket: WebSocket) => {
		const state = { alive: true };
		clients.set(socket, state);
		socket.on('pong', () => {
			state.alive = true;
		});
		socket.on('close', () => clients.delete(socket));
		// Without a listener, a socket error would crash the process. The close event follows and cleans up.
		socket.on('error', (error) => logger.debug({ err: error }, 'websocket error'));
	};

	/** Joins `stream` as a viewer; `release` runs once when the socket closes (to forget an idle Stream). */
	const joinViewer = (socket: WebSocket, stream: LiveStream, label: Record<string, string>, release: () => void) => {
		track(socket);
		viewerCount += 1;
		stream.addViewer(socket);
		logger.info({ ...label, viewers: viewerCount }, 'viewer joined');
		socket.on('message', () => socket.close(CLOSE_POLICY_VIOLATION, 'viewers send nothing'));
		socket.on('close', () => {
			viewerCount -= 1;
			stream.removeViewer(socket);
			release();
			logger.info({ ...label, viewers: viewerCount }, 'viewer left');
		});
	};

	const serveViewer = (socket: WebSocket, streamId: StreamId, rendition: Rendition) => {
		const stream = streamOf(streamId, rendition);
		joinViewer(socket, stream, { streamId, rendition }, () => forgetIfIdle(streamId, rendition));
	};

	const serveProducer = (socket: WebSocket, streamId: StreamId, rendition: Rendition) => {
		track(socket);
		const stream = streamOf(streamId, rendition);
		stream.attachProducer(socket)?.close(CLOSE_GOING_AWAY, 'replaced by a newer producer');
		const splitter = new Fmp4Splitter();
		logger.info({ streamId, rendition }, 'producer attached');
		socket.on('message', (data, isBinary) => {
			if (!isBinary || !Buffer.isBuffer(data)) {
				socket.close(CLOSE_UNSUPPORTED_DATA, 'binary media only');
				return;
			}
			// A replaced producer may still be sending until its close handshake ends; its bytes are dropped.
			if (!stream.isProducer(socket)) return;
			try {
				for (const segment of splitter.push(data)) {
					if (segment.kind === 'init') stream.publishInit(segment);
					else stream.publishFragment(segment.bytes);
				}
			} catch (error) {
				if (!(error instanceof Fmp4FormatError)) throw error;
				// The details go to the log. The producer gets a fixed close reason.
				logger.warn({ streamId, rendition, reason: error.message }, 'producer sent invalid media');
				socket.close(CLOSE_INVALID_DATA, 'invalid media');
			}
		});
		socket.on('close', () => {
			stream.detachProducer(socket);
			forgetIfIdle(streamId, rendition);
			logger.info({ streamId, rendition }, 'producer detached');
		});
	};

	const consultationStreamOf = (encounterId: EncounterId): LiveStream => {
		let stream = consultations.get(encounterId);
		if (!stream) {
			stream = new LiveStream(config.maxViewerBufferedBytes);
			consultations.set(encounterId, stream);
		}
		return stream;
	};
	const forgetConsultationIfIdle = (encounterId: EncounterId) => {
		if (consultations.get(encounterId)?.isIdle) consultations.delete(encounterId);
	};

	/**
	 * Asks the api again, now and then, whether this socket's caller may still use the consultation. The Encounter
	 * ending (or the token expiring) closes the socket with a code the browser can read, because it cannot read an
	 * upgrade status. A few failed asks in a row close it too: the gateway never keeps video flowing on a guess.
	 */
	const keepAuthorized = (
		socket: WebSocket,
		token: string,
		encounterId: EncounterId,
		role: 'patient' | 'clinician',
		closeSocket: (code: number, reason: string) => void = (code, reason) => socket.close(code, reason),
	) => {
		let failures = 0;
		let asking = false;
		const timer = setInterval(() => {
			if (asking) return;
			asking = true;
			authorizeConsultation(token, encounterId)
				.then((verdict) => {
					if (socket.readyState !== WebSocket.OPEN) return;
					if (verdict.outcome === 'unauthenticated') return closeSocket(CLOSE_SESSION_EXPIRED, 'session expired');
					if (verdict.outcome === 'denied' || (verdict.outcome === 'allowed' && verdict.role !== role)) {
						return closeSocket(CLOSE_CONSULTATION_ENDED, 'consultation ended');
					}
					failures = verdict.outcome === 'allowed' ? 0 : failures + 1;
					if (failures >= MAX_CONSULTATION_CHECK_FAILURES) closeSocket(CLOSE_TRY_AGAIN_LATER, 'api unavailable');
				})
				.finally(() => {
					asking = false;
				});
		}, config.consultationCheckMs);
		timer.unref();
		socket.on('close', () => clearInterval(timer));
	};

	const serveUploadSocket = (socket: WebSocket, encounterId: EncounterId, token: string) => {
		track(socket);
		uploads.add(socket);
		const stream = consultationStreamOf(encounterId);
		// One upload per Encounter: a newer one (the patient's reconnect) replaces the older, whose transcoder stops.
		const replaced = stream.attachProducer(socket);
		if (replaced) uploadHandles.get(replaced)?.close(CLOSE_UPLOAD_REPLACED, 'replaced by a newer upload');
		logger.info({ encounterId, uploads: uploads.size }, 'upload attached');
		const handle = serveUpload({
			socket,
			stream,
			spawnTranscoder,
			limits: {
				maxBytesPerSecond: config.maxUploadBytesPerSecond,
				firstBytesMs: config.uploadFirstBytesMs,
				maxFragmentsPerSecond: config.uploadMaxFragmentsPerSecond,
				maxSeconds: config.uploadMaxSeconds,
				firstFragmentMs: config.uploadFirstFragmentMs,
				stallMs: config.uploadStallMs,
			},
			logger,
			isCurrent: () => stream.isProducer(socket),
			closeGraceMs: config.uploadCloseGraceMs,
			onClosing: () => uploads.delete(socket),
			onTranscoder: (exited) => {
				transcoders.add(exited);
				void exited.finally(() => transcoders.delete(exited));
			},
		});
		uploadHandles.set(socket, handle);
		keepAuthorized(socket, token, encounterId, 'patient', handle.close);
		socket.on('close', () => {
			uploadHandles.delete(socket);
			uploads.delete(socket);
			stream.detachProducer(socket);
			forgetConsultationIfIdle(encounterId);
			logger.info({ encounterId, uploads: uploads.size }, 'upload detached');
		});
	};

	const serveWatchSocket = (socket: WebSocket, encounterId: EncounterId, token: string) => {
		joinViewer(socket, consultationStreamOf(encounterId), { encounterId }, () => forgetConsultationIfIdle(encounterId));
		keepAuthorized(socket, token, encounterId, 'clinician');
	};

	/**
	 * `/upload/<encounterId>` (the patient's recorder) and `/watch/<encounterId>` (the clinician's tile). The gateway
	 * knows nothing about patients or Stations: it verifies the token, then the api says whether this caller may take
	 * this role for this Encounter. A refusal, a missing Encounter and one of another patient look the same (403).
	 */
	const upgradeConsultation = async (
		request: IncomingMessage,
		socket: Duplex,
		head: Buffer,
		{ role, encounterId }: { role: 'upload' | 'watch'; encounterId: EncounterId },
	): Promise<void> => {
		const uploading = role === 'upload';
		const token = bearerTokenOf(request, uploading ? UPLOAD_SUBPROTOCOL : VIEWER_SUBPROTOCOL);
		if (!token) return rejectUpgrade(socket, 401);
		if (uploading && !ready) return rejectUpgrade(socket, 503);
		// Callers still being verified count against the caps, so a burst cannot overshoot them.
		if (
			uploading ? uploads.size + verifyingUploads >= config.maxUploads : viewerCount + verifying >= config.maxViewers
		) {
			return rejectUpgrade(socket, 503);
		}
		let verdict: Awaited<ReturnType<ConsultationAuthorizer>>;
		if (uploading) verifyingUploads += 1;
		else verifying += 1;
		try {
			await verifyAccessToken(token);
			verdict = await authorizeConsultation(token, encounterId);
		} catch {
			return rejectUpgrade(socket, 401);
		} finally {
			if (uploading) verifyingUploads -= 1;
			else verifying -= 1;
		}
		if (verdict.outcome === 'unauthenticated') return rejectUpgrade(socket, 401);
		if (verdict.outcome === 'unavailable') return rejectUpgrade(socket, 503);
		if (verdict.outcome === 'denied' || verdict.role !== (uploading ? 'patient' : 'clinician')) {
			return rejectUpgrade(socket, 403);
		}
		if (socket.destroyed) return;
		if (closing) return rejectUpgrade(socket, 503);
		if (uploading) {
			uploadSockets.handleUpgrade(request, socket, head, (ws) => serveUploadSocket(ws, encounterId, token));
		} else {
			viewerSockets.handleUpgrade(request, socket, head, (ws) => serveWatchSocket(ws, encounterId, token));
		}
	};

	const upgrade = async (request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> => {
		if (closing) return rejectUpgrade(socket, 503);
		try {
			await upgradeLimiter.consume(clientAddressOf(request, config.trustProxyHops));
		} catch {
			return rejectUpgrade(socket, 429);
		}
		// One span per connection, a child of the browser's span when the client offered a valid `traceparent`. It starts
		// only after the per-client limiter, so unauthenticated floods beyond the limit cost no span. It ends with the
		// socket, so a refused upgrade is a short span and a watched Stream lasts as long as the viewer does.
		const span = startConnectionSpan('teleward-media-gateway', 'ws.upgrade', traceparentOf(request), {
			'network.protocol.name': 'websocket',
		});
		socket.once('close', () => span.end());
		const path = pathOf(request);
		const consultation = path === undefined ? undefined : parseConsultationPath(path);
		if (consultation) {
			if (closing) return rejectUpgrade(socket, 503);
			return upgradeConsultation(request, socket, head, consultation);
		}
		const target = path === undefined ? undefined : parseStreamPath(path);
		// `patient-` ids belong to consultations. A Bed path must never reach one, even with the producer secret.
		if (!target || target.streamId.startsWith(PATIENT_STREAM_PREFIX)) return rejectUpgrade(socket, 404);
		if (closing) return rejectUpgrade(socket, 503);

		if (target.role === 'ingest') {
			if (!isProducer(request, config.ingestToken)) return rejectUpgrade(socket, 401);
			producerSockets.handleUpgrade(request, socket, head, (ws) =>
				serveProducer(ws, target.streamId, target.rendition),
			);
			return;
		}

		const token = bearerTokenOf(request, VIEWER_SUBPROTOCOL);
		if (!token) return rejectUpgrade(socket, 401);
		// Viewers still being verified count against the cap, so a burst cannot overshoot it.
		if (viewerCount + verifying >= config.maxViewers) return rejectUpgrade(socket, 503);
		let scopes: ReadonlySet<string>;
		let stations: ReadonlySet<string>;
		verifying += 1;
		try {
			({ scopes, stations } = await verifyAccessToken(token));
		} catch {
			return rejectUpgrade(socket, 401);
		} finally {
			verifying -= 1;
		}
		if (!scopes.has(VIEWER_SCOPE) || stations.size === 0) return rejectUpgrade(socket, 403);
		if (socket.destroyed) return;
		// The gateway began closing while the token was being verified: answer instead of leaving the client hanging.
		if (closing) return rejectUpgrade(socket, 503);
		viewerSockets.handleUpgrade(request, socket, head, (ws) => serveViewer(ws, target.streamId, target.rendition));
	};

	const server = createServer((request, response) => answerHttp(response, pathOf(request), closing, ready));
	server.on('clientError', (_error, socket) => socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'));
	server.on('upgrade', (request, socket, head) => {
		socket.on('error', () => undefined);
		upgrade(request, socket, head).catch((error: unknown) => {
			logger.error({ err: error }, 'upgrade failed');
			rejectUpgrade(socket, 500);
		});
	});

	let closed: Promise<void> | undefined;
	const close = (): Promise<void> => {
		closed ??= (async () => {
			closing = true;
			clearInterval(pinger);
			for (const socket of clients.keys()) socket.close(CLOSE_GOING_AWAY, 'gateway shutting down');
			// A peer that does not finish the closing handshake is cut off after the grace period.
			const cutOff = setTimeout(() => {
				for (const socket of clients.keys()) socket.terminate();
			}, SHUTDOWN_GRACE_MS);
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
				server.closeIdleConnections();
			});
			clearTimeout(cutOff);
			// Every socket is closed, so every transcoder was stopped: wait until none is left, but not for ever. A container
			// engine that hangs must not keep the gateway from exiting; what is left after the deadline is logged.
			let deadline: NodeJS.Timeout | undefined;
			const gaveUp = new Promise<'late'>((resolve) => {
				deadline = setTimeout(() => resolve('late'), config.transcoderShutdownMs);
			});
			const outcome = await Promise.race([Promise.all(transcoders).then(() => 'done' as const), gaveUp]);
			clearTimeout(deadline);
			if (outcome === 'late') logger.error({ transcoders: transcoders.size }, 'transcoders still running at shutdown');
			viewerSockets.close();
			producerSockets.close();
			uploadSockets.close();
		})();
		return closed;
	};
	return {
		server,
		close,
		setReady: (value) => {
			ready = value;
		},
	};
}
