import { readFileSync } from 'node:fs';
import { DEFAULT_MAX_BOX_BYTES, Fmp4FormatError, Fmp4Splitter, type Segment } from './fmp4.js';

/** Three seconds of real ffmpeg output (apps/stream-sim ffmpegArgs, `-t 3`): ftyp, moov, 3 GOPs, mfra. */
const fixture = readFileSync(new URL('../test/fixtures/bed-3s.fmp4', import.meta.url));

const box = (type: string, payload: Buffer = Buffer.alloc(0)) => {
	const header = Buffer.alloc(8);
	header.writeUInt32BE(8 + payload.length, 0);
	header.write(type, 4, 'latin1');
	return Buffer.concat([header, payload]);
};

/** The top-level boxes of the fixture, so tests can reorder and damage them. */
function topLevelBoxes(bytes: Buffer): { type: string; bytes: Buffer }[] {
	const boxes = [];
	for (let offset = 0; offset < bytes.length;) {
		const size = bytes.readUInt32BE(offset);
		boxes.push({
			type: bytes.toString('latin1', offset + 4, offset + 8),
			bytes: bytes.subarray(offset, offset + size),
		});
		offset += size;
	}
	return boxes;
}
const [ftyp, moov, moof1, mdat1, moof2, mdat2] = topLevelBoxes(fixture).map((entry) => entry.bytes) as [
	Buffer,
	Buffer,
	Buffer,
	Buffer,
	Buffer,
	Buffer,
];

function feed(chunks: Buffer[], maxBoxBytes?: number): Segment[] {
	const splitter = new Fmp4Splitter(maxBoxBytes);
	return chunks.flatMap((chunk) => splitter.push(chunk));
}

const chunked = (bytes: Buffer, size: number) =>
	Array.from({ length: Math.ceil(bytes.length / size) }, (_, index) =>
		bytes.subarray(index * size, (index + 1) * size),
	);

describe('Fmp4Splitter on real ffmpeg output', () => {
	it('splits the init segment and one segment per GOP, and ignores the trailing mfra', () => {
		const segments = feed([fixture]);
		expect(segments.map((segment) => segment.kind)).toEqual(['init', 'fragment', 'fragment', 'fragment']);
		expect(segments[0]).toMatchObject({ codec: 'avc1.42C01E' });
		expect(segments[0]!.bytes.equals(Buffer.concat([ftyp, moov]))).toBe(true);
		expect(segments[1]!.bytes.equals(Buffer.concat([moof1, mdat1]))).toBe(true);
		expect(segments[2]!.bytes.equals(Buffer.concat([moof2, mdat2]))).toBe(true);
	});

	it.each([1, 7, 8, 9, 1000, 4096, 65_536])('gives the same segments for chunks of %i bytes', (size) => {
		const whole = feed([fixture]);
		const pieces = feed(chunked(fixture, size));
		expect(pieces.map((segment) => segment.bytes.toString('hex'))).toEqual(
			whole.map((segment) => segment.bytes.toString('hex')),
		);
	});

	it('emits nothing for a truncated box and finishes it when the rest arrives', () => {
		const splitter = new Fmp4Splitter();
		expect(splitter.push(fixture.subarray(0, ftyp.length + moov.length - 1))).toEqual([]);
		expect(splitter.push(fixture.subarray(ftyp.length + moov.length - 1, ftyp.length + moov.length))).toHaveLength(1);
	});

	it('copies segments, so a producer that reuses its buffer cannot change what viewers receive', () => {
		const reused = Buffer.from(fixture);
		const [init] = feed([reused]);
		const before = Buffer.from(init!.bytes);
		reused.fill(0);
		expect(init!.bytes.equals(before)).toBe(true);
	});

	it('processes the fixture one byte at a time in under 200 ms', () => {
		const started = performance.now();
		feed(chunked(fixture, 1));
		expect(performance.now() - started).toBeLessThan(200);
	});
});

const sizeField = (value: number) => {
	const header = Buffer.alloc(8);
	header.writeUInt32BE(value, 0);
	header.write('ftyp', 4, 'latin1');
	return header;
};

const trunBox = (flags: number, count: number, tail = Buffer.alloc(0)) => {
	const head = Buffer.alloc(8);
	head.writeUInt32BE(flags, 0);
	head.writeUInt32BE(count, 4);
	return box('trun', Buffer.concat([head, tail]));
};

describe('Fmp4Splitter hostile input', () => {
	it.each([
		['size 0 (box runs to the end)', sizeField(0)],
		['size 1 (64-bit size)', sizeField(1)],
		['size 7 (smaller than its header)', sizeField(7)],
		['size 4 GiB - 1', sizeField(0xffff_ffff)],
		['size one over the limit', sizeField(DEFAULT_MAX_BOX_BYTES + 1)],
	])('rejects %s', (_name, bytes) => {
		expect(() => feed([bytes])).toThrow(Fmp4FormatError);
	});

	it('rejects a stream that does not start with ftyp', () => {
		expect(() => feed([moov])).toThrow('must start with ftyp');
		expect(() => feed([box('free'), ftyp])).toThrow(Fmp4FormatError);
	});

	it('rejects ftyp followed by anything but moov', () => {
		expect(() => feed([ftyp, moof1])).toThrow('followed by moov');
	});

	it('rejects a moov without a video track, without avcC and with damaged children', () => {
		expect(() => feed([ftyp, box('moov')])).toThrow('no H.264 video track');
		const trak = (stsdPayload: Buffer) =>
			box('trak', box('mdia', box('minf', box('stbl', box('stsd', Buffer.concat([Buffer.alloc(8), stsdPayload]))))));
		const avc1Without = box('avc1', Buffer.alloc(78));
		expect(() => feed([ftyp, box('moov', trak(avc1Without))])).toThrow('without avcC');
		const damaged = Buffer.from(moov);
		damaged.writeUInt32BE(0xffff, 8); // the first child (mvhd) claims to be larger than moov
		expect(() => feed([ftyp, damaged])).toThrow(Fmp4FormatError);
		expect(() => feed([ftyp, box('moov', Buffer.from([0, 0, 0]))])).toThrow(Fmp4FormatError);
	});

	it('rejects mdat without moof, moof without mdat, and unknown top-level boxes', () => {
		expect(() => feed([ftyp, moov, mdat1])).toThrow('unexpected top-level box');
		expect(() => feed([ftyp, moov, moof1, moof2])).toThrow('followed by mdat');
		expect(() => feed([ftyp, moov, box('emsg')])).toThrow('unexpected top-level box');
	});

	it('ignores free, skip and mfra boxes between fragments', () => {
		const segments = feed([ftyp, moov, box('free'), moof1, mdat1, box('skip'), moof2, mdat2, box('mfra')]);
		expect(segments.map((segment) => segment.kind)).toEqual(['init', 'fragment', 'fragment']);
	});

	it('rejects a fragment that does not start at a keyframe', () => {
		// trun first_sample_flags (offset found by value): mark the first sample as a non-sync sample.
		const damaged = Buffer.from(moof1);
		const trun = damaged.indexOf('trun') + 4;
		expect(damaged.readUInt32BE(trun + 12)).toBe(0x0200_0000);
		damaged.writeUInt32BE(0x0101_0000, trun + 12);
		expect(() => feed([ftyp, moov, damaged, mdat1])).toThrow('must start at a keyframe');
	});

	it('rejects a moof with no traf, no trun, no samples, and no flags to decide from', () => {
		expect(() => feed([ftyp, moov, box('moof')])).toThrow('without traf');
		expect(() => feed([ftyp, moov, box('moof', box('traf'))])).toThrow('without trun');
		expect(() => feed([ftyp, moov, box('moof', box('traf', trunBox(0, 0)))])).toThrow('without samples');
		expect(() => feed([ftyp, moov, box('moof', box('traf', trunBox(0, 1)))])).toThrow('no flags');
		expect(() => feed([ftyp, moov, box('moof', box('traf', trunBox(0x4, 1)))])).toThrow('truncated trun');
	});

	it('takes the first sample flags from the tfhd default when trun has none', () => {
		const tfhd = Buffer.alloc(12);
		tfhd.writeUInt32BE(0x20, 0); // default-sample-flags-present
		tfhd.writeUInt32BE(0x0200_0000, 8); // depends on nothing, sync
		const trun = Buffer.alloc(8);
		trun.writeUInt32BE(1, 4);
		const moof = box('moof', box('traf', Buffer.concat([box('tfhd', tfhd), box('trun', trun)])));
		expect(feed([ftyp, moov, moof, mdat1]).map((segment) => segment.kind)).toEqual(['init', 'fragment']);
	});

	it('does not buffer more than one box beyond the limit before failing', () => {
		const splitter = new Fmp4Splitter(1024);
		expect(() => splitter.push(sizeField(1025))).toThrow(Fmp4FormatError);
	});

	it('scans 50k tiny boxes in under 200 ms', () => {
		const stream = Buffer.concat([ftyp, moov, ...Array.from({ length: 50_000 }, () => box('free'))]);
		const started = performance.now();
		expect(feed([stream])).toHaveLength(1);
		expect(performance.now() - started).toBeLessThan(200);
	});
});
