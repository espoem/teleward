// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { matchRoutes, type RouteObject } from 'react-router';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_PATHS } from './api-paths';
import { forwardToApi } from './api-proxy.server';
import routes from './routes';

// A stand-in api on a real socket, so the test crosses the same fetch, stream and header handling as production.
let api: Server;
let apiUrl: string;
let seen: { method?: string; url?: string; headers: IncomingMessage['headers']; body: string };
let releaseSecondEvent: (() => void) | undefined;

beforeAll(async () => {
	api = createServer(async (request, response) => {
		let body = '';
		for await (const chunk of request) body += chunk;
		seen = { method: request.method, url: request.url, headers: request.headers, body };
		if (request.url === '/stations/events') {
			response.writeHead(200, { 'content-type': 'text/event-stream' });
			response.write('data: one\n\n');
			await new Promise<void>((resolve) => {
				releaseSecondEvent = resolve;
			});
			response.end('data: two\n\n');
		} else if (request.url === '/graphql/slow') {
			if (!response.destroyed) {
				await new Promise<void>((resolve) => response.once('close', resolve));
			}
			if (!response.writableEnded) response.end('late');
		} else if (request.url === '/fhir/moved') {
			response.writeHead(302, { location: '/fhir/elsewhere' }).end();
		} else if (request.url === '/graphql/gzip') {
			response.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' });
			response.end(gzipSync('{"ok":true}'));
		} else {
			response.writeHead(415, { 'content-type': 'application/problem+json' }).end('{"status":415}');
		}
	});
	await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
	apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((resolve) => api.close(resolve)));

const fromBrowser = (path: string, init: RequestInit = {}) =>
	new Request(`https://web.example${path}`, { ...init, headers: { host: 'web.example', ...init.headers } });

describe('the api proxy of the web server', () => {
	it('forwards method, path, query, body and headers, but not the web host', async () => {
		const response = await forwardToApi(
			fromBrowser('/rum/v1/traces?x=1', {
				method: 'POST',
				headers: { 'content-type': 'text/plain', authorization: 'Bearer t', traceparent: '00-a-b-01' },
				body: 'x',
			}),
			apiUrl,
		);
		expect(response.status).toBe(415);
		expect(response.headers.get('content-type')).toBe('application/problem+json');
		expect(seen).toMatchObject({ method: 'POST', url: '/rum/v1/traces?x=1', body: 'x' });
		expect(seen.headers).toMatchObject({ authorization: 'Bearer t', traceparent: '00-a-b-01' });
		expect(seen.headers.host).toBe(new URL(apiUrl).host);
	});

	it('streams an SSE answer event by event', async () => {
		const response = await forwardToApi(fromBrowser('/stations/events'), apiUrl);
		const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
		// Reading the first event before releasing the second proves the proxy streams instead of buffering.
		expect((await reader.read()).value).toBe('data: one\n\n');
		releaseSecondEvent?.();
		expect((await reader.read()).value).toBe('data: two\n\n');
	});

	it('hands a redirect to the browser instead of following it', async () => {
		const response = await forwardToApi(fromBrowser('/fhir/moved'), apiUrl);
		expect(response.status).toBe(302);
		expect(response.headers.get('location')).toBe('/fhir/elsewhere');
	});

	it('answers a request the browser has left instead of throwing', async () => {
		const leaving = new AbortController();
		const pending = forwardToApi(fromBrowser('/graphql/slow', { signal: leaving.signal }), apiUrl);
		leaving.abort();
		expect((await pending).status).toBe(499);
	});

	it('drops the encoding of a body fetch has already decoded', async () => {
		const response = await forwardToApi(fromBrowser('/graphql/gzip'), apiUrl);
		expect(response.headers.get('content-encoding')).toBeNull();
		expect(await response.json()).toEqual({ ok: true });
	});

	it('strips client-supplied forwarding headers to prevent IP/host spoofing', async () => {
		await forwardToApi(
			fromBrowser('/fhir/Patient', {
				headers: {
					'x-forwarded-for': '10.0.0.1',
					'x-real-ip': '10.0.0.1',
					'x-forwarded-host': 'evil.example',
					forwarded: 'for=10.0.0.1',
				},
			}),
			apiUrl,
		);
		expect(seen.headers['x-forwarded-for']).toBeUndefined();
		expect(seen.headers['x-real-ip']).toBeUndefined();
		expect(seen.headers['x-forwarded-host']).toBeUndefined();
		expect(seen.headers.forwarded).toBeUndefined();
	});

	it('rejects protocol-relative paths that would switch upstream origin (anti-SSRF)', async () => {
		const response = await forwardToApi(new Request('https://web.example//evil.example/fhir/Patient'), apiUrl);
		expect(response.status).toBe(400);
	});
});

describe('the route table', () => {
	type Entry = { id?: string; path?: string; file: string; index?: boolean; children?: Entry[] };
	const toObject = (entry: Entry): RouteObject =>
		({
			id: entry.id ?? entry.file,
			path: entry.path,
			index: entry.index,
			children: entry.children?.map(toObject),
		}) as RouteObject;
	const fileOf = (path: string) => {
		const files = new Map<string, string>();
		const walk = (entries: Entry[]) =>
			entries.forEach((e) => (files.set(e.id ?? e.file, e.file), walk(e.children ?? [])));
		walk(routes as Entry[]);
		return files.get(matchRoutes((routes as Entry[]).map(toObject), path)?.at(-1)?.route.id ?? '');
	};

	it.each(API_PATHS.flatMap((path) => [path, `${path}/v1/x`]))('sends %s to the api proxy', (path) =>
		expect(fileOf(path)).toBe('routes/api-proxy.tsx'),
	);

	it('keeps the pages that share a first segment with no api path', () =>
		expect(fileOf('/en/directory')).toBe('routes/directory/index.tsx'));

	it('matches the prefixes the Helm HTTPRoute sends to the api before the web sees them', () => {
		const gateway = readFileSync(
			new URL('../../../deploy/helm/teleward/templates/gateway.yaml', import.meta.url),
			'utf8',
		);
		for (const path of API_PATHS) expect(gateway).toContain(`type: PathPrefix\n            value: ${path}\n`);
	});
});
