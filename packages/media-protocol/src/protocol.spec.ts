import {
	AvcCodec,
	decodeViewerMessage,
	encodeViewerMessage,
	mimeTypeOf,
	parseStreamPath,
	StreamId,
	streamPath,
} from './protocol.js';

const HOSTILE = [
	'bed-1\n',
	'\u0001bed-1',
	'bed-1\u0085',
	'bed-1\u007f',
	' ',
	'',
	'   ',
	'-bed',
	'Bed-1',
	'bed_1',
	'bed 1',
	'bed/1',
	'..',
	'%2e%2e',
	'bed-1%00',
	'a'.repeat(64),
];

describe('StreamId', () => {
	it.each(['bed-1', 'a', '0', 'icu-7-bed-12', 'a'.repeat(63)])('accepts %s', (id) => {
		expect(StreamId.safeParse(id).success).toBe(true);
	});

	it.each(HOSTILE)('rejects %j', (id) => {
		expect(StreamId.safeParse(id).success).toBe(false);
	});

	it('scans 50k repeated characters in under 200 ms', () => {
		for (const hostile of ['a'.repeat(50_000), `${'a-'.repeat(25_000)}!`, '-'.repeat(50_000)]) {
			const started = performance.now();
			expect(StreamId.safeParse(hostile).success).toBe(false);
			expect(performance.now() - started).toBeLessThan(200);
		}
	});
});

describe('parseStreamPath', () => {
	it('round-trips both roles', () => {
		expect(parseStreamPath(streamPath('viewer', 'bed-1'))).toEqual({ role: 'viewer', streamId: 'bed-1' });
		expect(parseStreamPath(streamPath('ingest', 'bed-1'))).toEqual({ role: 'ingest', streamId: 'bed-1' });
	});

	it.each([
		'/',
		'/streams',
		'/streams/',
		'/streams/bed-1/',
		'/streams/bed-1/x',
		'/ingest',
		'/health',
		'/streams/Bed-1',
	])('gives nothing for %j', (path) => {
		expect(parseStreamPath(path)).toBeUndefined();
	});

	it.each(HOSTILE)('gives nothing for the hostile id %j', (id) => {
		expect(parseStreamPath(`/streams/${id}`)).toBeUndefined();
		expect(parseStreamPath(`/ingest/${id}`)).toBeUndefined();
	});
});

describe('AvcCodec', () => {
	it.each(['avc1.42C01E', 'avc1.640028', 'avc1.4D401F'])('accepts %s', (codec) => {
		expect(AvcCodec.safeParse(codec).success).toBe(true);
	});

	it.each(['avc1.42c01e', 'avc1.42C01E\n', 'avc1.42C01', 'avc1.42C01EE', 'hvc1.1.6.L93.B0', 'avc1.42C01E"; x="', ''])(
		'rejects %j',
		(codec) => {
			expect(AvcCodec.safeParse(codec).success).toBe(false);
		},
	);

	it('builds the MIME type MediaSource expects', () => {
		expect(mimeTypeOf('avc1.42C01E')).toBe('video/mp4; codecs="avc1.42C01E"');
	});
});

describe('viewer messages', () => {
	it.each([{ type: 'stream', codec: 'avc1.42C01E' } as const, { type: 'offline' } as const])(
		'round-trips %j',
		(message) => {
			expect(decodeViewerMessage(encodeViewerMessage(message))).toEqual(message);
		},
	);

	it.each([
		'',
		'null',
		'[]',
		'{}',
		'{"type":"stream"}',
		'{"type":"stream","codec":"avc1.42c01e"}',
		'{"type":"stream","codec":1}',
		'{"type":"unknown"}',
		'{"type":"offline"',
		'\u0000',
	])('ignores %j', (text) => {
		expect(decodeViewerMessage(text)).toBeUndefined();
	});

	it('drops unknown fields instead of passing them on', () => {
		expect(decodeViewerMessage('{"type":"offline","extra":"x"}')).toEqual({ type: 'offline' });
	});
});
