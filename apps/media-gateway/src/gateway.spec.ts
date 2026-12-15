import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { BEARER_SUBPROTOCOL_PREFIX, streamPath, VIEWER_SUBPROTOCOL } from '@teleward/media-protocol';
import { WebSocket } from 'ws';
import { clientAddressOf } from './gateway.js';
import {
	INGEST_TOKEN,
	openProducer,
	openViewer,
	rejectedUpgrade,
	startGateway,
	type Harness,
} from '../test-support/harness.js';

const fixture = readFileSync(new URL('../test/fixtures/bed-3s.fmp4', import.meta.url));
const boxAt = (offset: number) => fixture.subarray(offset, offset + fixture.readUInt32BE(offset));
const ftyp = boxAt(0);
const moov = boxAt(ftyp.length);
const moof1 = boxAt(ftyp.length + moov.length);
const mdat1 = boxAt(ftyp.length + moov.length + moof1.length);
const moof2 = boxAt(ftyp.length + moov.length + moof1.length + mdat1.length);
const mdat2 = boxAt(ftyp.length + moov.length + moof1.length + mdat1.length + moof2.length);
const moof3 = boxAt(ftyp.length + moov.length + moof1.length + mdat1.length + moof2.length + mdat2.length);
const mdat3 = boxAt(
	ftyp.length + moov.length + moof1.length + mdat1.length + moof2.length + mdat2.length + moof3.length,
);
const init = Buffer.concat([ftyp, moov]);
const gop1 = Buffer.concat([moof1, mdat1]);
const gop2 = Buffer.concat([moof2, mdat2]);
const gop3 = Buffer.concat([moof3, mdat3]);

const STREAM = { type: 'stream', codec: 'avc1.42C01E' };
const text = (value: unknown) => `text:${JSON.stringify(value)}`;
const bin = (buffer: Buffer) => `bin:${buffer.length}`;

let harness: Harness;
const open: { terminate(): void }[] = [];
const track = <T extends { socket: { terminate(): void } }>(recorder: T): T => {
	open.push(recorder.socket);
	return recorder;
};

beforeEach(async () => {
	harness = await startGateway();
});
afterEach(async () => {
	for (const socket of open.splice(0)) socket.terminate();
	await harness.close();
});

const viewer = async (streamId = 'bed-1', options = {}) => track(await openViewer(harness, streamId, options));
const producer = async (streamId = 'bed-1', token?: string) => track(await openProducer(harness, streamId, token));

describe('late joiner', () => {
	it('gets the init segment and then the last GOP, and then every later GOP once', async () => {
		const source = await producer();
		source.socket.send(init);
		source.socket.send(gop1);
		source.socket.send(gop2);
		// Chunk boundaries do not matter to the gateway: a GOP may arrive in many messages.
		await new Promise((resolve) => setTimeout(resolve, 50));

		const late = await viewer();
		await late.waitFor(() => late.messages.length >= 3, 'init and the last GOP');
		expect(late.trace).toEqual([text(STREAM), bin(init), bin(gop2)]);
		const [, initMessage, gopMessage] = late.messages;
		expect(initMessage).toMatchObject({ binary: true });
		expect(initMessage!.binary && initMessage!.bytes.equals(init)).toBe(true);
		expect(gopMessage!.binary && gopMessage!.bytes.equals(gop2)).toBe(true);

		source.socket.send(gop3.subarray(0, 100));
		source.socket.send(gop3.subarray(100));
		await late.waitFor(() => late.messages.length >= 4, 'the next GOP');
		expect(late.trace).toEqual([text(STREAM), bin(init), bin(gop2), bin(gop3)]);
	});

	it('gets the init segment alone before the first GOP completes', async () => {
		const source = await producer();
		source.socket.send(init);
		await new Promise((resolve) => setTimeout(resolve, 30));
		const early = await viewer();
		await early.waitFor(() => early.messages.length >= 2, 'init');
		expect(early.trace).toEqual([text(STREAM), bin(init)]);
		source.socket.send(gop1);
		await early.waitFor(() => early.messages.length >= 3, 'the first GOP');
		expect(early.trace[2]).toBe(bin(gop1));
	});

	it('does not mix Streams', async () => {
		const bed1 = await producer('bed-1');
		bed1.socket.send(init);
		const bed2 = await viewer('bed-2');
		await bed2.waitFor(() => bed2.messages.length >= 1, 'the offline message');
		expect(bed2.trace).toEqual([text({ type: 'offline' })]);
	});
});

describe('Renditions', () => {
	it('keeps one cache per Rendition: a 720p viewer never receives 360p bytes, and the reverse', async () => {
		const sd = track(await openProducer(harness, 'bed-1', INGEST_TOKEN, '360p'));
		const hd = track(await openProducer(harness, 'bed-1', INGEST_TOKEN, '720p'));
		sd.socket.send(Buffer.concat([init, gop1]));
		// A 720p producer needs its own init segment; the fixture is 360p, so only the routing is under test here.
		hd.socket.send(Buffer.concat([init, gop2]));
		await new Promise((resolve) => setTimeout(resolve, 50));

		const sdViewer = await viewer('bed-1');
		const hdViewer = track(await openViewer(harness, 'bed-1', {}, '720p'));
		await sdViewer.waitFor(() => sdViewer.messages.length >= 3, 'the 360p Stream');
		await hdViewer.waitFor(() => hdViewer.messages.length >= 3, 'the 720p Stream');
		expect(sdViewer.trace).toEqual([text(STREAM), bin(init), bin(gop1)]);
		expect(hdViewer.trace).toEqual([text(STREAM), bin(init), bin(gop2)]);
	});

	it('shows a 720p viewer as offline while only the 360p producer is live', async () => {
		const sd = await producer();
		sd.socket.send(Buffer.concat([init, gop1]));
		await new Promise((resolve) => setTimeout(resolve, 30));
		const hd = track(await openViewer(harness, 'bed-1', {}, '720p'));
		await hd.waitFor(() => hd.messages.length >= 1, 'the offline message');
		expect(hd.trace).toEqual([text({ type: 'offline' })]);

		// The 720p producer arriving later reaches the waiting 720p viewer and nobody else.
		const sdWatcher = await viewer();
		await sdWatcher.waitFor(() => sdWatcher.messages.length >= 3, 'the 360p Stream');
		const hdSource = track(await openProducer(harness, 'bed-1', INGEST_TOKEN, '720p'));
		hdSource.socket.send(Buffer.concat([init, gop3]));
		await hd.waitFor(() => hd.messages.length >= 4, 'the 720p Stream');
		expect(hd.trace).toEqual([text({ type: 'offline' }), text(STREAM), bin(init), bin(gop3)]);
		expect(sdWatcher.trace).toEqual([text(STREAM), bin(init), bin(gop1)]);
	});

	it('does not let a 720p producer replace the 360p one', async () => {
		const sd = await producer();
		track(await openProducer(harness, 'bed-1', INGEST_TOKEN, '720p'));
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(sd.closed).toBeUndefined();
		expect(sd.socket.readyState).toBe(WebSocket.OPEN);
	});

	it.each([
		'/streams/bed-1/360p',
		'/streams/bed-1/1080p',
		'/streams/bed-1/720p/',
		'/streams/bed-1/720P',
		'/streams/bed-1/%37%32%30p',
		'/ingest/bed-1/360p',
	])('answers 404 for the unknown Rendition path %s', async (path) => {
		const token = await harness.token();
		const viewerRejected = await rejectedUpgrade(`${harness.url}${path}`, [
			VIEWER_SUBPROTOCOL,
			`${BEARER_SUBPROTOCOL_PREFIX}${token}`,
		]);
		expect(viewerRejected.status).toBe(404);
		expect(viewerRejected.body).toBe('');
		const producerRejected = await rejectedUpgrade(`${harness.url}${path}`, undefined, {
			headers: { authorization: `Bearer ${INGEST_TOKEN}` },
		});
		expect(producerRejected.status).toBe(404);
	});

	it('rejects a bed viewer token that has user/*.read but no station-* group with 403', async () => {
		const tokenWithoutStation = await harness.token({ 'cognito:groups': ['doctor'] });
		const rejected = await rejectedUpgrade(`${harness.url}/streams/bed-1`, [
			VIEWER_SUBPROTOCOL,
			`${BEARER_SUBPROTOCOL_PREFIX}${tokenWithoutStation}`,
		]);
		expect(rejected.status).toBe(403);
	});
});

describe('Stream lifecycle', () => {
	it('tells a waiting viewer when a producer arrives and when it leaves', async () => {
		const waiting = await viewer();
		await waiting.waitFor(() => waiting.messages.length >= 1, 'offline');
		const source = await producer();
		source.socket.send(Buffer.concat([init, gop1]));
		await waiting.waitFor(() => waiting.messages.length >= 4, 'the live Stream');
		expect(waiting.trace).toEqual([text({ type: 'offline' }), text(STREAM), bin(init), bin(gop1)]);

		source.socket.close();
		await waiting.waitFor(() => waiting.messages.length >= 5, 'offline again');
		expect(waiting.trace.at(-1)).toBe(text({ type: 'offline' }));
		expect(waiting.socket.readyState).toBe(WebSocket.OPEN);

		// No stale video for a viewer that joins after the producer left.
		const afterwards = await viewer();
		await afterwards.waitFor(() => afterwards.messages.length >= 1, 'offline');
		expect(afterwards.trace).toEqual([text({ type: 'offline' })]);
	});

	it('lets a newer producer replace the live one and ignores the replaced one', async () => {
		const first = await producer();
		first.socket.send(Buffer.concat([init, gop1]));
		const second = await producer();
		await first.waitFor(() => first.closed !== undefined, 'the first producer to be closed');
		expect(first.closed).toEqual({ code: 1001, reason: 'replaced by a newer producer' });
		// The replaced producer's video is gone at once: a viewer that joins now is told the Stream is offline.
		const watching = await viewer();
		await watching.waitFor(() => watching.messages.length >= 1, 'offline');
		expect(watching.trace).toEqual([text({ type: 'offline' })]);
		second.socket.send(Buffer.concat([init, gop2]));
		await watching.waitFor(() => watching.messages.length >= 4, 'the second producer Stream');
		expect(watching.trace).toEqual([text({ type: 'offline' }), text(STREAM), bin(init), bin(gop2)]);
	});

	it('closes a producer that sends invalid media or text, with a fixed reason, and keeps viewers', async () => {
		const watching = await viewer();
		await watching.waitFor(() => watching.messages.length >= 1, 'offline');
		const broken = await producer();
		broken.socket.send(Buffer.from('this is not an mp4 file at all'));
		await broken.waitFor(() => broken.closed !== undefined, 'the close');
		expect(broken.closed).toEqual({ code: 1007, reason: 'invalid media' });
		expect(watching.socket.readyState).toBe(WebSocket.OPEN);

		const chatty = await producer();
		chatty.socket.send('hello');
		await chatty.waitFor(() => chatty.closed !== undefined, 'the close');
		expect(chatty.closed).toEqual({ code: 1003, reason: 'binary media only' });
	});

	it('closes a viewer that sends anything', async () => {
		const talkative = await viewer();
		talkative.socket.send('hello');
		await talkative.waitFor(() => talkative.closed !== undefined, 'the close');
		expect(talkative.closed?.code).toBe(1008);
	});

	it('closes a viewer that falls behind, so it reconnects at the live edge, and keeps serving the others', async () => {
		await harness.close();
		// Big enough that a quick viewer in this same busy process is not mistaken for a slow one, small enough for 25 MB to fill it.
		harness = await startGateway({ maxViewerBufferedBytes: 4 * 1024 * 1024 });
		const source = await producer();
		source.socket.send(init);
		const slow = await viewer();
		const quick = await viewer();
		await slow.waitFor(() => slow.messages.length >= 2, 'init');
		// Stop reading from the TCP socket so the gateway's send buffer fills: ws has no public pause for a client.
		// oxlint-disable-next-line no-underscore-dangle
		const tcp = (slow.socket as unknown as { _socket: { pause(): void; resume(): void } })._socket;
		tcp.pause();
		const big = Buffer.concat([moof1, mdat1]);
		for (let sent = 0; sent < 400; sent += 1) {
			source.socket.send(big);
			if (sent % 20 === 0) await new Promise((resolve) => setTimeout(resolve, 5));
		}
		await quick.waitFor(() => quick.messages.length >= 100, 'fragments for the quick viewer', 20_000);
		tcp.resume();
		await slow.waitFor(() => slow.closed !== undefined, 'the slow viewer to be closed', 20_000);
		expect(slow.closed?.code).toBe(1013);
		expect(quick.socket.readyState).toBe(WebSocket.OPEN);
		// It pushes about 25 MB through loopback, which takes longer while the other targets run in parallel.
	}, 30_000);
});

describe('keepalive', () => {
	it('pings every client under the 60 s ALB idle timeout, and the client answers on its own', async () => {
		await harness.close();
		harness = await startGateway({ pingIntervalMs: 40 });
		const watching = await viewer();
		const source = await producer();
		await watching.waitFor(() => watching.pings.length >= 3, 'three pings');
		await source.waitFor(() => source.pings.length >= 3, 'three pings for the producer');
		expect(watching.socket.readyState).toBe(WebSocket.OPEN);
	});

	it('terminates a client that stops answering pings', async () => {
		await harness.close();
		harness = await startGateway({ pingIntervalMs: 40 });
		const deaf = await viewer('bed-1', { autoPong: false });
		await deaf.waitFor(() => deaf.closed !== undefined, 'the dead connection to be dropped');
		expect(deaf.closed?.code).toBe(1006);
	});
});

const bearer = (token: string) => `${BEARER_SUBPROTOCOL_PREFIX}${token}`;

const viewerUrl = () => `${harness.url}${streamPath('viewer', 'bed-1')}`;
const ingestUrl = () => `${harness.url}${streamPath('ingest', 'bed-1')}`;

describe('viewer authorization fails closed', () => {
	const url = viewerUrl;

	it('rejects a request without credentials, with a bare 401 and no body', async () => {
		for (const protocols of [undefined, [VIEWER_SUBPROTOCOL]]) {
			const rejected = await rejectedUpgrade(url(), protocols);
			expect(rejected).toMatchObject({ status: 401, body: '' });
			expect(rejected.headers['www-authenticate']).toBe('Bearer');
		}
	});

	it('rejects a bearer without the media subprotocol, and two bearers', async () => {
		const token = await harness.token();
		expect((await rejectedUpgrade(url(), [bearer(token)])).status).toBe(401);
		const other = await harness.token({ sub: 'someone-else' });
		expect((await rejectedUpgrade(url(), [VIEWER_SUBPROTOCOL, bearer(token), bearer(other)])).status).toBe(401);
	});

	it('does not read a token from the URL', async () => {
		const token = await harness.token();
		expect((await rejectedUpgrade(`${url()}?access_token=${token}`, [VIEWER_SUBPROTOCOL])).status).toBe(401);
		expect(
			(
				await rejectedUpgrade(`${url()}?access_token=${token}`, undefined, {
					headers: { authorization: `Bearer ${token}` },
				})
			).status,
		).toBe(401);
	});

	it.each([
		['not a JWT', 'abc'],
		['an empty token', ''],
		['two segments', 'aaa.bbb'],
		['four segments', 'a.b.c.d'],
		['non base64url characters', 'aaa.b%b.ccc'],
		['an oversized token', `${'a'.repeat(9000)}.b.c`],
	])('rejects %s', async (_name, token) => {
		expect((await rejectedUpgrade(url(), [VIEWER_SUBPROTOCOL, bearer(token)])).status).toBe(401);
	});

	it.each([
		['an expired token', async () => harness.token({}, { expires: '-1m' }), 401],
		['a token signed by another key', async () => harness.token({}, { key: harness.foreignKey }), 401],
		['a token for another client', async () => harness.token({ client_id: 'other' }), 401],
		['an id token', async () => harness.token({ token_use: 'id' }), 401],
		['a token without the scope', async () => harness.token({ scope: 'openid patient/*.read' }), 403],
		['a token without any scope', async () => harness.token({ scope: undefined }), 403],
	])('rejects %s with %i and no body', async (_name, makeToken, status) => {
		const rejected = await rejectedUpgrade(url(), [VIEWER_SUBPROTOCOL, bearer(await makeToken())]);
		expect(rejected).toMatchObject({ status, body: '' });
	});

	it('refuses viewers beyond the cap with 503', async () => {
		await harness.close();
		harness = await startGateway({ maxViewers: 2 });
		await viewer();
		await viewer();
		const token = await harness.token();
		expect((await rejectedUpgrade(url(), [VIEWER_SUBPROTOCOL, bearer(token)])).status).toBe(503);
	});

	it('does not let a burst of unverified viewers overshoot the cap', async () => {
		await harness.close();
		harness = await startGateway({ maxViewers: 3 });
		const token = await harness.token();
		const attempts = await Promise.all(
			Array.from({ length: 10 }, async () => {
				const socket = new WebSocket(url(), [VIEWER_SUBPROTOCOL, bearer(token)]);
				open.push(socket);
				return new Promise<number>((resolve) => {
					socket.once('open', () => resolve(101));
					socket.once('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0));
					socket.once('error', () => undefined);
				});
			}),
		);
		expect(attempts.filter((status) => status === 101)).toHaveLength(3);
		expect(attempts.filter((status) => status === 503)).toHaveLength(7);
	});
});

const flood = async (count: number, headers: Record<string, string> = {}) =>
	Promise.all(
		Array.from({ length: count }, async () => {
			const rejected = await rejectedUpgrade(viewerUrl(), [VIEWER_SUBPROTOCOL, bearer('aaa.bbb.ccc')], { headers });
			return rejected.status;
		}),
	);

describe('upgrade flood', () => {
	it('limits upgrades per client before any token is verified', async () => {
		await harness.close();
		let verified = 0;
		harness = await startGateway({ upgradesPerMinute: 5 }, (verify) => async (token) => {
			verified += 1;
			return verify(token);
		});
		const statuses = await flood(200);
		expect(statuses.filter((status) => status === 401)).toHaveLength(5);
		expect(statuses.filter((status) => status === 429)).toHaveLength(195);
		expect(verified).toBe(5);
	});

	it('answers 429 with a Retry-After and no body, and limits producers and unknown paths too', async () => {
		await harness.close();
		harness = await startGateway({ upgradesPerMinute: 2 });
		await rejectedUpgrade(`${harness.url}/nope`, [VIEWER_SUBPROTOCOL]);
		await rejectedUpgrade(ingestUrl(), undefined, { headers: { authorization: 'Bearer wrong' } });
		const limited = await rejectedUpgrade(ingestUrl(), undefined, {
			headers: { authorization: `Bearer ${INGEST_TOKEN}` },
		});
		expect(limited).toMatchObject({ status: 429, body: '' });
		expect(limited.headers['retry-after']).toBe('60');
	});

	it('does not let a client escape the limit by writing X-Forwarded-For when no proxy is trusted', async () => {
		await harness.close();
		harness = await startGateway({ upgradesPerMinute: 3, trustProxyHops: 0 });
		const statuses = await Promise.all(
			Array.from({ length: 10 }, (_unused, index) =>
				rejectedUpgrade(viewerUrl(), [VIEWER_SUBPROTOCOL], { headers: { 'x-forwarded-for': `10.0.0.${index}` } }).then(
					(rejected) => rejected.status,
				),
			),
		);
		expect(statuses.filter((status) => status === 429)).toHaveLength(7);
	});

	it('counts the address the trusted proxy appended, not what the client wrote to its left', async () => {
		await harness.close();
		harness = await startGateway({ upgradesPerMinute: 3, trustProxyHops: 1 });
		const statuses = await Promise.all(
			Array.from({ length: 10 }, (_unused, index) =>
				rejectedUpgrade(viewerUrl(), [VIEWER_SUBPROTOCOL], {
					headers: { 'x-forwarded-for': `10.0.0.${index}, 203.0.113.9` },
				}).then((rejected) => rejected.status),
			),
		);
		expect(statuses.filter((status) => status === 429)).toHaveLength(7);
		// Another client behind the same proxy has its own budget.
		const other = await rejectedUpgrade(viewerUrl(), [VIEWER_SUBPROTOCOL], {
			headers: { 'x-forwarded-for': '198.51.100.7' },
		});
		expect(other.status).toBe(401);
	});

	it.each([
		['no trusted proxy ignores the header', 0, '1.1.1.1, 2.2.2.2', '127.0.0.1'],
		['one proxy: the last entry', 1, '1.1.1.1, 2.2.2.2', '2.2.2.2'],
		['two proxies: the second from the right', 2, '1.1.1.1, 2.2.2.2, 3.3.3.3', '2.2.2.2'],
		['a missing header falls back to the peer', 1, undefined, '127.0.0.1'],
		['fewer entries than proxies falls back to the peer', 2, '2.2.2.2', '127.0.0.1'],
		['an empty entry falls back to the peer', 1, '1.1.1.1,', '127.0.0.1'],
	])('clientAddressOf: %s', (_name, hops, header, expected) => {
		const request = {
			socket: { remoteAddress: '127.0.0.1' },
			headers: header === undefined ? {} : { 'x-forwarded-for': header },
		} as unknown as Parameters<typeof clientAddressOf>[0];
		expect(clientAddressOf(request, hops)).toBe(expected);
	});
});

describe('producer authorization fails closed', () => {
	const url = ingestUrl;

	it.each([
		['no header', undefined],
		['an empty bearer', 'Bearer '],
		['the wrong secret', `Bearer ${'x'.repeat(48)}`],
		['a prefix of the secret', `Bearer ${INGEST_TOKEN.slice(0, 40)}`],
		['the secret with a suffix', `Bearer ${INGEST_TOKEN}x`],
		['basic auth', `Basic ${INGEST_TOKEN}`],
		['a 2 kB header', `Bearer ${'a'.repeat(2000)}`],
	])('rejects %s with a bare 401', async (_name, authorization) => {
		const rejected = await rejectedUpgrade(
			url(),
			undefined,
			authorization === undefined ? {} : { headers: { authorization } },
		);
		expect(rejected).toMatchObject({ status: 401, body: '' });
	});

	it('does not accept a clinician access token as the producer secret', async () => {
		const rejected = await rejectedUpgrade(url(), undefined, {
			headers: { authorization: `Bearer ${await harness.token()}` },
		});
		expect(rejected.status).toBe(401);
	});

	it('does not read the secret from the URL', async () => {
		expect((await rejectedUpgrade(`${url()}?token=${INGEST_TOKEN}`)).status).toBe(401);
	});
});

describe('HTTP surface', () => {
	it('answers the health check and 404 problem+json for anything else', async () => {
		const base = harness.url.replace('ws:', 'http:');
		expect(await (await fetch(`${base}/health`)).json()).toEqual({ status: 'ok' });
		const missing = await fetch(`${base}/nope`);
		expect(missing.status).toBe(404);
		expect(missing.headers.get('content-type')).toBe('application/problem+json');
		expect(await missing.json()).toEqual({ type: 'about:blank', title: 'Not Found', status: 404 });
	});

	it.each([
		'/streams/Bed-1',
		'/streams/',
		'/streams/bed-1/extra',
		'/streams/bed%2D1',
		`/streams/${'a'.repeat(64)}`,
		'/ingest/-x',
	])('rejects a WebSocket upgrade to %s with 404', async (path) => {
		const rejected = await rejectedUpgrade(`${harness.url}${path}`, [
			VIEWER_SUBPROTOCOL,
			`${BEARER_SUBPROTOCOL_PREFIX}${await harness.token()}`,
		]);
		expect(rejected.status).toBe(404);
	});

	it('survives a request target that is not a valid URL', async () => {
		const port = Number(new URL(harness.url).port);
		const raw = createConnection({ host: '127.0.0.1', port });
		raw.write('GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
		const [reply] = (await once(raw, 'data')) as [Buffer];
		expect(reply.toString().split('\r\n')[0]).toBe('HTTP/1.1 404 Not Found');
		const base = harness.url.replace('ws:', 'http:');
		expect((await fetch(`${base}/health`)).status).toBe(200);
	});

	it('answers a malformed request with a fixed 400', async () => {
		const raw = createConnection({ host: '127.0.0.1', port: Number(new URL(harness.url).port) });
		raw.write('NOT HTTP\r\n\r\n');
		const [reply] = (await once(raw, 'data')) as [Buffer];
		expect(reply.toString()).toBe('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
	});
});

describe('shutdown', () => {
	it('answers 503 on /health while closing, so the load balancer stops routing viewers to it', async () => {
		// A request that is half sent when close() begins is not idle, so its connection survives to be answered.
		const raw = createConnection({ host: '127.0.0.1', port: Number(new URL(harness.url).port) });
		await once(raw, 'connect');
		raw.write('GET /health HTTP/1.1\r\nHost: x\r\nConnection: close\r\n');
		await new Promise((resolve) => setTimeout(resolve, 50));
		const closing = harness.gateway.close();
		raw.write('\r\n');
		const [reply] = (await once(raw, 'data')) as [Buffer];
		expect(reply.toString().split('\r\n')[0]).toBe('HTTP/1.1 503 Service Unavailable');
		expect(reply.toString()).toContain('{"status":"closing"}');
		await closing;
	});

	it('rejects a viewer whose token verified after shutdown began, instead of dropping the socket', async () => {
		await harness.close();
		const held = Promise.withResolvers<void>();
		const reached = Promise.withResolvers<void>();
		harness = await startGateway({}, (verify) => async (token) => {
			reached.resolve();
			await held.promise;
			return verify(token);
		});
		const upgrade = rejectedUpgrade(viewerUrl(), [VIEWER_SUBPROTOCOL, bearer(await harness.token())]);
		await reached.promise;
		const closing = harness.gateway.close();
		held.resolve();
		expect(await upgrade).toMatchObject({ status: 503, body: '' });
		await closing;
	});

	it('closes every socket with 1001 and can be called twice', async () => {
		const source = await producer();
		const watching = await viewer();
		await Promise.all([harness.close(), harness.close()]);
		await Promise.all([
			source.waitFor(() => source.closed !== undefined, 'close'),
			watching.waitFor(() => watching.closed !== undefined, 'close'),
		]);
		expect(watching.closed?.code).toBe(1001);
		expect(source.closed?.code).toBe(1001);
	});
});
