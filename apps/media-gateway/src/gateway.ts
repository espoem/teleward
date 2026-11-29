import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type { AccessTokenVerifier } from '@teleward/identity';
import { parseStreamPath, VIEWER_SUBPROTOCOL, type Rendition, type StreamId } from '@teleward/media-protocol';
import type { Logger } from 'pino';
import { RateLimiterMemory } from 'rate-limiter-flexible';
import { WebSocketServer, type WebSocket } from 'ws';
import type { GatewayConfig } from './config.js';
import { isProducer, viewerTokenOf } from './credentials.js';
import { Fmp4FormatError, Fmp4Splitter } from './fmp4.js';
import { LiveStream } from './stream.js';

/** The SMART scope a viewer's access token must carry; the same one the api asks of a clinician. */
export const VIEWER_SCOPE = 'user/*.read';

/** A producer sends ffmpeg's stdout in chunks of at most a few tens of kilobytes. */
const MAX_PRODUCER_MESSAGE_BYTES = 1024 * 1024;
/** Viewers send nothing, so any real payload is a protocol violation. */
const MAX_VIEWER_MESSAGE_BYTES = 128;
const SHUTDOWN_GRACE_MS = 1000;

const CLOSE_GOING_AWAY = 1001;
const CLOSE_UNSUPPORTED_DATA = 1003;
const CLOSE_INVALID_DATA = 1007;
const CLOSE_POLICY_VIOLATION = 1008;

export interface GatewayOptions {
	config: Pick<
		GatewayConfig,
		'ingestToken' | 'pingIntervalMs' | 'maxViewers' | 'maxViewerBufferedBytes' | 'upgradesPerMinute' | 'trustProxyHops'
	>;
	verifyAccessToken: AccessTokenVerifier;
	logger: Logger;
}

export interface Gateway {
	server: Server;
	/** Closes every socket and the HTTP server. Safe to call more than once. */
	close(): Promise<void>;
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

function answerHttp(response: ServerResponse, path: string | undefined, closing: boolean): void {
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

export function createGateway({ config, verifyAccessToken, logger }: GatewayOptions): Gateway {
	// One LiveStream per Rendition of a Stream: each has its own producer, init segment and last GOP.
	const streams = new Map<string, LiveStream>();
	const clients = new Map<WebSocket, { alive: boolean }>();
	let viewerCount = 0;
	let verifying = 0;
	let closing = false;
	// Counted before any token is verified, so a flood of bad upgrades costs a map lookup, not a signature check.
	const upgradeLimiter = new RateLimiterMemory({ points: config.upgradesPerMinute, duration: 60 });

	const viewerSockets = new WebSocketServer({
		noServer: true,
		maxPayload: MAX_VIEWER_MESSAGE_BYTES,
		handleProtocols: (protocols) => (protocols.has(VIEWER_SUBPROTOCOL) ? VIEWER_SUBPROTOCOL : false),
	});
	const producerSockets = new WebSocketServer({ noServer: true, maxPayload: MAX_PRODUCER_MESSAGE_BYTES });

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

	const serveViewer = (socket: WebSocket, streamId: StreamId, rendition: Rendition) => {
		track(socket);
		viewerCount += 1;
		const stream = streamOf(streamId, rendition);
		stream.addViewer(socket);
		logger.info({ streamId, rendition, viewers: viewerCount }, 'viewer joined');
		socket.on('message', () => socket.close(CLOSE_POLICY_VIOLATION, 'viewers send nothing'));
		socket.on('close', () => {
			viewerCount -= 1;
			stream.removeViewer(socket);
			forgetIfIdle(streamId, rendition);
			logger.info({ streamId, rendition, viewers: viewerCount }, 'viewer left');
		});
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

	const upgrade = async (request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> => {
		if (closing) return rejectUpgrade(socket, 503);
		try {
			await upgradeLimiter.consume(clientAddressOf(request, config.trustProxyHops));
		} catch {
			return rejectUpgrade(socket, 429);
		}
		const path = pathOf(request);
		const target = path === undefined ? undefined : parseStreamPath(path);
		if (!target) return rejectUpgrade(socket, 404);
		if (closing) return rejectUpgrade(socket, 503);

		if (target.role === 'ingest') {
			if (!isProducer(request, config.ingestToken)) return rejectUpgrade(socket, 401);
			producerSockets.handleUpgrade(request, socket, head, (ws) =>
				serveProducer(ws, target.streamId, target.rendition),
			);
			return;
		}

		const token = viewerTokenOf(request);
		if (!token) return rejectUpgrade(socket, 401);
		// Viewers still being verified count against the cap, so a burst cannot overshoot it.
		if (viewerCount + verifying >= config.maxViewers) return rejectUpgrade(socket, 503);
		let scopes: ReadonlySet<string>;
		verifying += 1;
		try {
			({ scopes } = await verifyAccessToken(token));
		} catch {
			return rejectUpgrade(socket, 401);
		} finally {
			verifying -= 1;
		}
		if (!scopes.has(VIEWER_SCOPE)) return rejectUpgrade(socket, 403);
		if (socket.destroyed) return;
		// The gateway began closing while the token was being verified: answer instead of leaving the client hanging.
		if (closing) return rejectUpgrade(socket, 503);
		viewerSockets.handleUpgrade(request, socket, head, (ws) => serveViewer(ws, target.streamId, target.rendition));
	};

	const server = createServer((request, response) => answerHttp(response, pathOf(request), closing));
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
			viewerSockets.close();
			producerSockets.close();
		})();
		return closed;
	};
	return { server, close };
}
