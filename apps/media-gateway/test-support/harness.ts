import { once } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { createAccessTokenVerifier } from '@teleward/identity';
import {
	BEARER_SUBPROTOCOL_PREFIX,
	consultationPath,
	streamPath,
	UPLOAD_SUBPROTOCOL,
	VIEWER_SUBPROTOCOL,
	type EncounterId,
	type Rendition,
	type StreamId,
} from '@teleward/media-protocol';
import { pino } from 'pino';
import { WebSocket, type ClientOptions } from 'ws';
import { createGateway, type Gateway, type GatewayOptions } from '../src/gateway.js';

export const ISSUER = 'http://localhost:4566/eu-north-1_test';
export const CLIENT_ID = 'spa-client';
export const INGEST_TOKEN = 'i'.repeat(48);

export interface Harness {
	gateway: Gateway;
	/** `ws://127.0.0.1:<port>` */
	url: string;
	/** A signed access token; `claims` and `options` override the defaults of a clinician token. */
	token(claims?: Record<string, unknown>, options?: { expires?: string; key?: CryptoKey }): Promise<string>;
	foreignKey: CryptoKey;
	close(): Promise<void>;
}

let cachedKeys:
	| Promise<{
			jwk: Awaited<ReturnType<typeof exportJWK>> & { kid: string; alg: string; use: string };
			privateKey: CryptoKey;
			foreignKey: CryptoKey;
	  }>
	| undefined;

function testKeys() {
	cachedKeys ??= (async () => {
		const [{ publicKey, privateKey }, { privateKey: foreignKey }] = await Promise.all([
			generateKeyPair('RS256'),
			generateKeyPair('RS256'),
		]);
		const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
		return { jwk, privateKey, foreignKey };
	})();
	return cachedKeys;
}

/** A real gateway on an ephemeral loopback port, verifying real RS256 tokens against a local key set. */
export async function startGateway(
	config: Partial<GatewayOptions['config']> = {},
	/** Wraps the real verifier, e.g. to count or to hold a verification. */
	wrapVerifier: (verify: GatewayOptions['verifyAccessToken']) => GatewayOptions['verifyAccessToken'] = (verify) =>
		verify,
	/** The consultation collaborators; the default refuses every consultation and has no transcoder. */
	collaborators: Partial<Pick<GatewayOptions, 'authorizeConsultation' | 'spawnTranscoder'>> = {},
): Promise<Harness> {
	const { jwk, privateKey, foreignKey } = await testKeys();
	const gateway = createGateway({
		config: {
			ingestToken: INGEST_TOKEN,
			pingIntervalMs: 25_000,
			maxViewers: 50,
			maxViewerBufferedBytes: 8 << 20,
			upgradesPerMinute: 10_000,
			trustProxyHops: 0,
			consultationCheckMs: 60_000,
			maxUploads: 8,
			maxUploadChunkBytes: 256 * 1024,
			maxUploadBytesPerSecond: 375_000,
			uploadFirstBytesMs: 10_000,
			uploadCloseGraceMs: 2000,
			uploadMaxFragmentsPerSecond: 25,
			uploadMaxSeconds: 3600,
			transcoderShutdownMs: 5000,
			uploadFirstFragmentMs: 20_000,
			uploadStallMs: 10_000,
			...config,
		},
		verifyAccessToken: wrapVerifier(
			createAccessTokenVerifier({ issuer: ISSUER, clientId: CLIENT_ID, getKey: createLocalJWKSet({ keys: [jwk] }) }),
		),
		authorizeConsultation: collaborators.authorizeConsultation ?? (() => Promise.resolve({ outcome: 'denied' })),
		spawnTranscoder:
			collaborators.spawnTranscoder ??
			(() => {
				throw new Error('this test starts no transcoder');
			}),
		logger: pino({ level: 'silent' }),
	});
	gateway.server.listen(0, '127.0.0.1');
	await once(gateway.server, 'listening');
	const port = (gateway.server.address() as AddressInfo).port;
	return {
		gateway,
		url: `ws://127.0.0.1:${port}`,
		foreignKey,
		token: (claims = {}, options = {}) =>
			new SignJWT({
				token_use: 'access',
				client_id: CLIENT_ID,
				scope: 'openid user/*.read',
				'cognito:groups': ['doctor', 'station-icu-1'],
				...claims,
			})
				.setProtectedHeader({ alg: 'RS256', kid: 'k1' })
				.setIssuer(ISSUER)
				.setIssuedAt()
				.setExpirationTime(options.expires ?? '1h')
				.sign(options.key ?? privateKey),
		close: () => gateway.close(),
	};
}

export type Message = { binary: true; bytes: Buffer } | { binary: false; text: string };

/** A client socket that records every message, in order. */
export class Recorder {
	readonly messages: Message[] = [];
	readonly pings: number[] = [];
	closed: { code: number; reason: string } | undefined;

	constructor(readonly socket: WebSocket) {
		socket.on('message', (data, binary) => {
			this.messages.push(binary ? { binary, bytes: data as Buffer } : { binary, text: data.toString() });
		});
		socket.on('ping', () => this.pings.push(Date.now()));
		socket.on('close', (code, reason) => {
			this.closed = { code, reason: reason.toString() };
		});
	}

	async waitFor(predicate: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
		const deadline = Date.now() + timeoutMs;
		while (!predicate()) {
			if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
	}

	/** Compact trace of the messages: `text:<json>` or `bin:<length>`. */
	get trace(): string[] {
		return this.messages.map((message) => (message.binary ? `bin:${message.bytes.length}` : `text:${message.text}`));
	}
}

export async function openViewer(
	harness: Pick<Harness, 'url' | 'token'>,
	streamId: StreamId,
	options: ClientOptions = {},
	rendition: Rendition = '360p',
) {
	const token = await harness.token();
	const socket = new WebSocket(
		`${harness.url}${streamPath('viewer', streamId, rendition)}`,
		[VIEWER_SUBPROTOCOL, `${BEARER_SUBPROTOCOL_PREFIX}${token}`],
		options,
	);
	const recorder = new Recorder(socket);
	await once(socket, 'open');
	return recorder;
}

export async function openProducer(
	harness: Pick<Harness, 'url'>,
	streamId: StreamId,
	token = INGEST_TOKEN,
	rendition: Rendition = '360p',
) {
	const socket = new WebSocket(`${harness.url}${streamPath('ingest', streamId, rendition)}`, {
		headers: { authorization: `Bearer ${token}` },
	});
	const recorder = new Recorder(socket);
	await once(socket, 'open');
	return recorder;
}

/** The status line and body of a rejected upgrade. Rejects when the upgrade unexpectedly succeeds. */
export async function rejectedUpgrade(
	url: string,
	protocols?: string[],
	options: ClientOptions = {},
): Promise<{ status: number; body: string; headers: IncomingMessage['headers'] }> {
	const socket = new WebSocket(url, protocols, options);
	socket.on('error', () => undefined);
	return new Promise((resolve, reject) => {
		socket.once('open', () => {
			socket.terminate();
			reject(new Error('the upgrade was accepted'));
		});
		socket.once('unexpected-response', (_request, response) => {
			let body = '';
			response.on('data', (chunk: Buffer) => (body += chunk.toString()));
			response.on('end', () => resolve({ status: response.statusCode ?? 0, body, headers: response.headers }));
		});
	});
}

/** A patient's upload socket for an Encounter. `token` is the bearer; the default is a fresh valid token. */
export async function openUpload(
	harness: Pick<Harness, 'url' | 'token'>,
	encounterId: EncounterId,
	token?: string,
	options: ClientOptions = {},
) {
	const bearer = token ?? (await harness.token());
	const socket = new WebSocket(
		`${harness.url}${consultationPath('upload', encounterId)}`,
		[UPLOAD_SUBPROTOCOL, `${BEARER_SUBPROTOCOL_PREFIX}${bearer}`],
		options,
	);
	const recorder = new Recorder(socket);
	await once(socket, 'open');
	return recorder;
}

/** A clinician's watch socket for an Encounter's webcam Stream. */
export async function openWatch(
	harness: Pick<Harness, 'url' | 'token'>,
	encounterId: EncounterId,
	token?: string,
	options: ClientOptions = {},
) {
	const bearer = token ?? (await harness.token());
	const socket = new WebSocket(
		`${harness.url}${consultationPath('watch', encounterId)}`,
		[VIEWER_SUBPROTOCOL, `${BEARER_SUBPROTOCOL_PREFIX}${bearer}`],
		options,
	);
	const recorder = new Recorder(socket);
	await once(socket, 'open');
	return recorder;
}
