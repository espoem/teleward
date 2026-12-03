import {
	AvcCodec,
	consultationPath,
	encounterOfStreamId,
	parseConsultationPath,
	patientStreamId,
	viewerPathOf,
	decodeViewerMessage,
	encodeViewerMessage,
	mimeTypeOf,
	parseStreamPath,
	Rendition,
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
		expect(parseStreamPath(streamPath('viewer', 'bed-1'))).toEqual({
			role: 'viewer',
			streamId: 'bed-1',
			rendition: '360p',
		});
		expect(parseStreamPath(streamPath('ingest', 'bed-1'))).toEqual({
			role: 'ingest',
			streamId: 'bed-1',
			rendition: '360p',
		});
	});

	it('names the Rendition in one segment, and 360p has none', () => {
		expect(streamPath('viewer', 'bed-1', '360p')).toBe('/streams/bed-1');
		expect(streamPath('viewer', 'bed-1', '720p')).toBe('/streams/bed-1/720p');
		expect(streamPath('ingest', 'bed-2', '720p')).toBe('/ingest/bed-2/720p');
		expect(parseStreamPath('/streams/bed-1/720p')).toEqual({ role: 'viewer', streamId: 'bed-1', rendition: '720p' });
		expect(parseStreamPath('/ingest/bed-2/720p')).toEqual({ role: 'ingest', streamId: 'bed-2', rendition: '720p' });
	});

	it.each([
		'/streams/bed-1/360p',
		'/streams/bed-1/720p/',
		'/streams/bed-1/720p/x',
		'/streams/bed-1/1080p',
		'/streams/bed-1/720P',
		'/streams/bed-1/720p\n',
		'/streams/bed-1/\u0001720p',
		'/streams/bed-1/720p\u0085',
		'/streams/bed-1/ 720p',
		'/streams/bed-1/',
		'/streams/bed-1//720p',
		'/streams/bed-1/%37%32%30p',
		'/streams//720p',
		'/ingest/bed-1/360p',
	])('gives nothing for the rendition path %j', (path) => {
		expect(parseStreamPath(path)).toBeUndefined();
	});

	it('scans a path of 50k slashes or characters in under 200 ms', () => {
		for (const hostile of [
			`/streams/bed-1/${'7'.repeat(50_000)}`,
			`/streams/${'/'.repeat(50_000)}`,
			`/streams/a${'/720p'.repeat(12_500)}`,
		]) {
			const started = performance.now();
			expect(parseStreamPath(hostile)).toBeUndefined();
			expect(performance.now() - started).toBeLessThan(200);
		}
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

describe('Rendition', () => {
	it.each(['360p', '720p'])('accepts %s', (value) => {
		expect(Rendition.safeParse(value).success).toBe(true);
	});
	it.each(['', ' ', '720p\n', '720P', '1080p', '720', 'p720', '\u0001', '\u0085720p', null, 720])(
		'rejects %j',
		(value) => {
			expect(Rendition.safeParse(value).success).toBe(false);
		},
	);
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

describe('patient webcam paths', () => {
	const id = '019b0f3c-3a2b-7c4d-8e5f-0123456789ab';
	it('round-trips both roles', () => {
		expect(parseConsultationPath(consultationPath('upload', id))).toEqual({ role: 'upload', encounterId: id });
		expect(parseConsultationPath(consultationPath('watch', id))).toEqual({ role: 'watch', encounterId: id });
		expect(consultationPath('watch', id)).toBe(`/watch/${id}`);
	});
	it.each([
		'',
		'/upload',
		'/upload/',
		`/upload/${id}/`,
		`/upload/${id}/720p`,
		`/upload/${id}\n`,
		`/upload/${id.toUpperCase()}`,
		`/upload/\u0001${id}`,
		`/upload/${id}\u0085`,
		`/upload/ ${id}`,
		`/upload/${id}%00`,
		`/upload/${id.slice(0, 35)}`,
		`/upload/${id}0`,
		'/upload/00000000-0000-0000-0000-000000000000',
		'/upload/ffffffff-ffff-ffff-ffff-ffffffffffff',
		'/upload/../watch',
		`/ingest/${id}`,
		`/streams/${id}`,
		`/watchx/${id}`,
		`/WATCH/${id}`,
	])('gives nothing for %j', (path) => {
		expect(parseConsultationPath(path)).toBeUndefined();
	});
	it('scans 50k characters in under 200 ms', () => {
		for (const hostile of [
			`/upload/${'a'.repeat(50_000)}`,
			`/watch/${'-'.repeat(50_000)}`,
			`/upload/${'/'.repeat(50_000)}`,
		]) {
			const started = performance.now();
			expect(parseConsultationPath(hostile)).toBeUndefined();
			expect(performance.now() - started).toBeLessThan(200);
		}
	});
	it('names the viewer Stream of an Encounter, and only of an Encounter', () => {
		expect(patientStreamId(id)).toBe(`patient-${id}`);
		expect(encounterOfStreamId(`patient-${id}`)).toBe(id);
		for (const streamId of [
			'bed-1',
			'patient-',
			'patient-bed-1',
			`patient-${id}x`,
			`patient-${id.toUpperCase()}`,
			`xpatient-${id}`,
		]) {
			expect(encounterOfStreamId(streamId)).toBeUndefined();
		}
	});
	it('opens a Bed at its Rendition and a patient webcam through the watch path', () => {
		expect(viewerPathOf('bed-1')).toBe('/streams/bed-1');
		expect(viewerPathOf('bed-1', '720p')).toBe('/streams/bed-1/720p');
		expect(viewerPathOf(patientStreamId(id))).toBe(`/watch/${id}`);
	});
});
