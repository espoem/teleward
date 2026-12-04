import { readFileSync } from 'node:fs';
import { containerRunArgs, FFMPEG_IMAGE, ffmpegArgs, RENDITION_PROFILES } from './ffmpeg.js';

const dockerfile = readFileSync(new URL('../../../deploy/stream-sim.Dockerfile', import.meta.url), 'utf8');

describe('FFMPEG_IMAGE', () => {
	it('is pinned by a sha256 digest', () => {
		expect(FFMPEG_IMAGE).toMatch(/^docker\.io\/mwader\/static-ffmpeg@sha256:[0-9a-f]{64}$/);
	});

	it('is the digest deploy/stream-sim.Dockerfile copies ffmpeg from', () => {
		const digest = FFMPEG_IMAGE.split('@')[1];
		expect(dockerfile).toContain(`FROM docker.io/mwader/static-ffmpeg:9.1@${digest} AS ffmpeg`);
	});
});

describe('ffmpegArgs', () => {
	const args = ffmpegArgs();
	const after = (flag: string) => args[args.indexOf(flag) + 1];

	it('encodes the 360p grid Rendition as baseline H.264 with a one-second GOP', () => {
		expect(after('-i')).toBe('testsrc2=size=640x360:rate=25');
		expect(after('-profile:v')).toBe('baseline');
		expect(after('-level')).toBe('3.0');
		expect(after('-g')).toBe(String(RENDITION_PROFILES['360p'].fps * RENDITION_PROFILES['360p'].gopSeconds));
		expect(after('-keyint_min')).toBe(after('-g'));
		expect(after('-sc_threshold')).toBe('0');
	});

	it('encodes the 720p Focus Rendition at level 3.1 with the same one-second GOP', () => {
		const hd = ffmpegArgs('720p');
		const hdAfter = (flag: string) => hd[hd.indexOf(flag) + 1];
		expect(hdAfter('-i')).toBe('testsrc2=size=1280x720:rate=25');
		expect(hdAfter('-profile:v')).toBe('baseline');
		// 1280x720 is 3600 macroblocks; level 3.0 stops at 1620, so 3.0 would not decode.
		expect(hdAfter('-level')).toBe('3.1');
		expect(hdAfter('-g')).toBe('25');
		expect(hdAfter('-keyint_min')).toBe('25');
		expect(Number.parseInt(hdAfter('-b:v')!)).toBeGreaterThan(Number.parseInt(after('-b:v')!));
	});

	it('writes one fragment per keyframe, with the init segment first, to stdout', () => {
		expect(after('-movflags')).toBe('frag_keyframe+empty_moov+default_base_moof');
		expect(args.at(-1)).toBe('pipe:1');
	});

	it('runs in real time, so late joiners see a live Stream rather than a burst', () => {
		expect(args).toContain('-re');
	});
});

describe('containerRunArgs', () => {
	it('passes the Rendition to ffmpeg', () => {
		expect(containerRunArgs('n', '720p')).toContain('testsrc2=size=1280x720:rate=25');
		expect(containerRunArgs('n')).toContain('testsrc2=size=640x360:rate=25');
	});

	it('runs the pinned image with no network, no capabilities and a read-only root', () => {
		const args = containerRunArgs('teleward-stream-sim-bed-1-abc');
		expect(args.slice(0, 5)).toEqual(['run', '--rm', '-i', '--name', 'teleward-stream-sim-bed-1-abc']);
		expect(args).toEqual(expect.arrayContaining(['--network', 'none', '--cap-drop', 'ALL', '--read-only']));
		// Not root, and no memory or CPU ceiling: the synthetic encoders (720p included) run unthrottled.
		expect(args[args.indexOf('--user') + 1]).toBe('65534:65534');
		expect(args).not.toContain('--cpus');
		expect(args).not.toContain('--memory');
		expect(args[args.indexOf(FFMPEG_IMAGE) + 1]).toBe('-hide_banner');
	});
});
