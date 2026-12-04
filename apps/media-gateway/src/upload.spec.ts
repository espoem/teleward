import { containerOf, transcodeArgs } from './upload.js';

const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(20)]);
const webm = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(20)]);

describe('containerOf', () => {
	it('tells MP4 and WebM apart by their first bytes', () => {
		expect(containerOf(mp4)).toBe('mp4');
		expect(containerOf(webm)).toBe('webm');
	});

	it.each([
		['fewer than twelve bytes', mp4.subarray(0, 11)],
		['nothing', Buffer.alloc(0)],
		['ftyp at the wrong offset', Buffer.concat([Buffer.alloc(8), Buffer.from('ftyp'), Buffer.alloc(8)])],
		['an EBML id one byte off', Buffer.concat([Buffer.from('1a45dfa4', 'hex'), Buffer.alloc(20)])],
		['EBML not at the start', Buffer.concat([Buffer.from([0]), Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(20)])],
		['Ftyp in capitals', Buffer.concat([Buffer.alloc(4), Buffer.from('FTYP'), Buffer.alloc(8)])],
	])('refuses %s', (_name, bytes) => {
		expect(containerOf(bytes)).toBeUndefined();
	});

	it('reads a view into a larger buffer at its own offset', () => {
		const pool = Buffer.concat([Buffer.alloc(100), mp4]);
		expect(containerOf(pool.subarray(100))).toBe('mp4');
		expect(containerOf(pool.subarray(99))).toBeUndefined();
	});
});

describe('transcodeArgs', () => {
	const args = transcodeArgs('webm', 3600);
	const after = (flag: string) => args[args.indexOf(flag) + 1];

	it.each(['mp4', 'webm'] as const)('pins the %s demuxer and opens nothing but stdin', (container) => {
		const own = transcodeArgs(container, 3600);
		expect(own[own.indexOf('-f') + 1]).toBe(container);
		expect(own[own.indexOf('-protocol_whitelist') + 1]).toBe('pipe');
		expect(own[own.indexOf('-i') + 1]).toBe('pipe:0');
		// The demuxer flag comes before the input it applies to.
		expect(own.indexOf('-f')).toBeLessThan(own.indexOf('-i'));
	});

	it('writes the 360p Baseline fragmented MP4 every Bed tile plays, with a keyframe every second', () => {
		expect(after('-profile:v')).toBe('baseline');
		expect(after('-level')).toBe('3.0');
		expect(after('-g')).toBe('25');
		expect(after('-sc_threshold')).toBe('0');
		expect(after('-movflags')).toBe('frag_keyframe+empty_moov+default_base_moof');
		expect(args.at(-1)).toBe('pipe:1');
		expect(after('-vf')).toContain('scale=640:360:force_original_aspect_ratio=decrease');
		expect(after('-vf')).toContain('fps=25');
	});

	it('paces the input to real time, bounds the frame rate before scaling, caps the duration and drops audio', () => {
		const input = args.indexOf('-i');
		expect(args.indexOf('-re')).toBeGreaterThan(-1);
		// `-re` is an input option: before the `-i` it applies to.
		expect(args.indexOf('-re')).toBeLessThan(input);
		// `fps` runs first, so frames above 25 a second are dropped before the expensive scale.
		expect(after('-vf')!.indexOf('fps=25')).toBe(0);
		expect(after('-t')).toBe('3600');
		expect(args.indexOf('-t')).toBeGreaterThan(input);
		expect(args).toContain('-an');
	});
});
