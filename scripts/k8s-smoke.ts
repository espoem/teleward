// The seam test CI runs against the chart through the Envoy Gateway. `init` creates a throwaway
// RSA key pair and a public JWKS for the local-only issuer fixture; `check` signs one short-lived
// access token and asserts the public seams (page, health, the web to api Directory fetch, SSE heartbeat, WS upgrade refusal).
// No credential is committed and no application auth code is changed.
import { createSign, generateKeyPairSync } from 'node:crypto';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import WS from 'ws';
import * as z from 'zod/mini';

const root = new URL('../', import.meta.url);
const smokeDir = new URL('.smoke/', root);
const keyFile = fileURLToPath(new URL('private.pem', smokeDir));
const jwksFile = fileURLToPath(new URL('jwks.json', smokeDir));

const ISSUER = 'http://issuer:8080/teleward-smoke';
const CLIENT_ID = 'teleward-smoke';
const STATION = 'icu-1';

/** The Directory page is server-rendered: its loader makes the web pod call the api in-cluster. */
export const directoryPath = '/en/directory';

// Only these exact loopback forms count as a local port-forward. No userinfo, path, query or look-alike host.
const LOOPBACK_GATEWAY = /^https?:\/\/(localhost|127\.0\.0\.1):[0-9]+\/?$/;

// A compact JWS: three base64url segments. The token comes from Cognito on EKS or from `init` locally.
const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

const SmokeEnv = z.object({
	// URL() trims surrounding whitespace, so reject it before the URL parser normalises the value.
	GATEWAY_URL: z.prefault(
		z.pipe(
			z.string().check(z.refine((value: string) => !/\s/.test(value), 'must not contain whitespace')),
			z.url({ protocol: /^https?$/ }),
		),
		'http://127.0.0.1:8080',
	),
	HOST_HEADER: z.prefault(z.string().check(z.minLength(1), z.regex(/^[a-z0-9.-]+$/)), 'teleward.local'),
	SMOKE_TIMEOUT_MS: z.prefault(z.coerce.number().check(z.int(), z.minimum(1000), z.maximum(120_000)), 30_000),
	// The signed-in EKS check uses a real Cognito access token; it is never logged.
	SMOKE_BEARER_TOKEN: z.optional(z.string().check(z.regex(JWT))),
	// The default only talks to a port-forward on loopback. A remote Gateway needs an explicit opt-in.
	SMOKE_ALLOW_REMOTE_GATEWAY: z.prefault(z.enum(['0', '1']), '0'),
});

export function smokeEnv(source: NodeJS.ProcessEnv = process.env): z.output<typeof SmokeEnv> {
	const env = z.parse(SmokeEnv, source);
	const loopback = LOOPBACK_GATEWAY.test(env.GATEWAY_URL);
	if (env.SMOKE_ALLOW_REMOTE_GATEWAY !== '1' && !loopback) {
		throw new Error(
			`GATEWAY_URL must point at a loopback Gateway (http://127.0.0.1:8080 or https://127.0.0.1:8443); set SMOKE_ALLOW_REMOTE_GATEWAY=1 only for a deliberate remote https:// endpoint.`,
		);
	}
	// Every check sends an Authorization bearer (the locally signed token or a real Cognito one), so a
	// cleartext hop beyond the loopback port-forward would expose it. The opt-in never waives this.
	if (!loopback && new URL(env.GATEWAY_URL).protocol !== 'https:') {
		throw new Error(
			'GATEWAY_URL must use https:// for a non-loopback Gateway: the bearer token never crosses cleartext http.',
		);
	}
	return env;
}

/** The TLS server name is the route hostname, so SNI selects the listener and the certificate is checked against it. */
export function tlsServerName(env: z.output<typeof SmokeEnv>): string | undefined {
	return new URL(env.GATEWAY_URL).protocol === 'https:' ? env.HOST_HEADER : undefined;
}

/** A heartbeat is a bare SSE comment line; data lines and CRLF are not heartbeats. */
export function heartbeatSeen(chunks: readonly string[]): boolean {
	const text = chunks.join('');
	return /(?:^|\n): heartbeat\r?(?:\n|$)/.test(text);
}

const base64url = (value: string | Uint8Array): string => Buffer.from(value).toString('base64url');

interface Claims {
	readonly iss: string;
	readonly aud: string;
	readonly client_id: string;
	readonly token_use: 'access';
	readonly scope: string;
	readonly 'cognito:groups': readonly string[];
	readonly sub: string;
	readonly iat: number;
	readonly exp: number;
}

export function accessToken(privatePem: string, now = Date.now()): string {
	const claims: Claims = {
		iss: ISSUER,
		aud: CLIENT_ID,
		client_id: CLIENT_ID,
		token_use: 'access',
		scope: 'teleward/user/*.read teleward/user/*.write',
		'cognito:groups': [`station-${STATION}`],
		sub: 'smoke',
		iat: Math.floor(now / 1000),
		exp: Math.floor(now / 1000) + 300,
	};
	const message = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'smoke-1' }))}.${base64url(JSON.stringify(claims))}`;
	const signature = createSign('RSA-SHA256').update(message).sign(privatePem);
	return `${message}.${base64url(signature)}`;
}

function init(): void {
	const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
	const publicJwk = publicKey.export({ format: 'jwk' });
	const jwks = { keys: [{ ...publicJwk, alg: 'RS256', use: 'sig', kid: 'smoke-1' }] };
	mkdirSync(smokeDir, { recursive: true, mode: 0o700 });
	writeFileSync(jwksFile, `${JSON.stringify(jwks)}\n`, { mode: 0o644 });
	writeFileSync(keyFile, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
	console.log(`issuer=${ISSUER}`);
	console.log(`clientId=${CLIENT_ID}`);
	console.log(`jwks=${jwksFile}`);
}

// Node's fetch forbids overriding Host; the Gateway matches routes by hostname, so use node:http.
function request(
	env: z.output<typeof SmokeEnv>,
	path: string,
	headers: Record<string, string> = {},
): Promise<IncomingMessage> {
	return new Promise((resolve, reject) => {
		const url = new URL(path, env.GATEWAY_URL);
		const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
		const req = send(
			url,
			{ method: 'GET', headers: { host: env.HOST_HEADER, ...headers }, servername: tlsServerName(env) },
			resolve,
		);
		req.setTimeout(env.SMOKE_TIMEOUT_MS, () => req.destroy(new Error('request timed out')));
		req.on('error', reject);
		req.end();
	});
}

async function readBody(response: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of response) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks).toString();
}

async function checkPage(env: z.output<typeof SmokeEnv>): Promise<void> {
	const response = await request(env, '/');
	const body = await readBody(response);
	if (response.statusCode !== 200 || !/<html[\s>]/i.test(body)) {
		throw new Error(`web page: expected 200 html, got ${response.statusCode}: ${body.slice(0, 200)}`);
	}
	console.log('ok: web page loads through the Gateway');
}

async function checkDirectory(env: z.output<typeof SmokeEnv>): Promise<void> {
	// The web pod's loader fetches the api in-cluster; a NetworkPolicy that blocks it answers 503.
	const response = await request(env, directoryPath);
	const body = await readBody(response);
	if (response.statusCode !== 200) {
		throw new Error(
			`directory: expected 200 from the web to api fetch, got ${response.statusCode}: ${body.slice(0, 200)}`,
		);
	}
	console.log('ok: the web pod reaches the api (/en/directory returns 200 through the Gateway)');
}

async function checkHealth(env: z.output<typeof SmokeEnv>): Promise<void> {
	const response = await request(env, '/health');
	const body = JSON.parse(await readBody(response)) as { status?: string; database?: string };
	if (response.statusCode !== 200 || body.status !== 'ok' || body.database !== 'up') {
		throw new Error(`api health: expected 200 ok/up, got ${response.statusCode}: ${JSON.stringify(body)}`);
	}
	console.log('ok: api health answers through the Gateway');
}

async function checkSse(env: z.output<typeof SmokeEnv>, token: string): Promise<void> {
	const response = await request(env, `/stations/${STATION}/events`, {
		authorization: `Bearer ${token}`,
		accept: 'text/event-stream',
	});
	if (response.statusCode !== 200) {
		const body = await readBody(response);
		throw new Error(`SSE: expected an open 200 stream, got ${response.statusCode}: ${body.slice(0, 200)}`);
	}
	const chunks: string[] = [];
	const deadline = Date.now() + env.SMOKE_TIMEOUT_MS;
	try {
		for await (const chunk of response) {
			chunks.push((chunk as Buffer).toString());
			if (heartbeatSeen(chunks)) {
				console.log('ok: SSE stream holds open and delivers a heartbeat');
				return;
			}
			if (Date.now() > deadline) break;
		}
	} finally {
		response.destroy();
	}
	throw new Error(`SSE: no heartbeat in ${env.SMOKE_TIMEOUT_MS} ms (chunks: ${chunks.length})`);
}

async function checkWebSocket(env: z.output<typeof SmokeEnv>): Promise<void> {
	// The default 360p Rendition has no segment in the path (packages/media-protocol/src/protocol.ts).
	const url = new URL('/streams/bed-1', env.GATEWAY_URL);
	url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
	await new Promise<void>((resolve, reject) => {
		// ws hands these options to https.request, whose `servername` sets the SNI; its typings omit it.
		const options: WS.ClientOptions & { servername?: string | undefined } = {
			headers: { Host: env.HOST_HEADER },
			servername: tlsServerName(env),
		};
		const socket = new WS(url, 'teleward.media.v1', options);
		const timer = setTimeout(() => {
			socket.terminate();
			reject(new Error('WS: upgrade attempt timed out'));
		}, env.SMOKE_TIMEOUT_MS);
		const finish = (error?: Error) => {
			clearTimeout(timer);
			if (error) reject(error);
			else resolve();
		};
		socket.on('unexpected-response', (_request, response) => {
			// A viewer without a bearer subprotocol must be refused by the service, not by the proxy.
			finish(response.statusCode === 401 ? undefined : new Error(`WS: expected 401, got ${response.statusCode}`));
		});
		socket.on('open', () => {
			socket.close();
			finish(new Error('WS: an unauthorized upgrade was accepted'));
		});
		socket.on('error', (error: Error) => finish(error));
	});
	console.log('ok: WebSocket upgrade reaches the service and is refused with 401');
}

async function check(env: z.output<typeof SmokeEnv>): Promise<void> {
	const token = env.SMOKE_BEARER_TOKEN ?? accessToken(readFileSync(keyFile, 'utf8'));
	await checkPage(env);
	await checkHealth(env);
	await checkDirectory(env);
	await checkSse(env, token);
	await checkWebSocket(env);
}

const invokedDirectly = process.argv[1]?.endsWith('k8s-smoke.ts') ?? false;
const mode = invokedDirectly ? process.argv[2] : undefined;
if (mode === 'init') {
	init();
} else if (mode === 'check') {
	const env = smokeEnv(process.env);
	await check(env);
} else if (invokedDirectly) {
	console.error('usage: k8s-smoke.ts init|check');
	process.exitCode = 2;
}
