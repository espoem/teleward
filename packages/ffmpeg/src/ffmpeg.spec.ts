import { readFileSync } from 'node:fs';
import { containerRunArgs, encodeArgs, FFMPEG_IMAGE, RENDITION_PROFILES, UPLOAD_CEILING } from './ffmpeg.js';

describe('containerRunArgs', () => {
	const args = containerRunArgs('teleward-test', ['-version']);

	it('names the container and runs the pinned image with ffmpeg arguments after it', () => {
		expect(args.slice(0, 5)).toEqual(['run', '--rm', '-i', '--name', 'teleward-test']);
		expect(args.slice(args.indexOf(FFMPEG_IMAGE))).toEqual([FFMPEG_IMAGE, '-version']);
	});

	it('gives hostile input no network, no capabilities, no root and a read-only root', () => {
		const pair = (flag: string) => args[args.indexOf(flag) + 1];
		expect(pair('--user')).toBe('65534:65534');
		expect(pair('--network')).toBe('none');
		expect(pair('--cap-drop')).toBe('ALL');
		expect(pair('--security-opt')).toBe('no-new-privileges');
		expect(args).toContain('--read-only');
	});

	it('bounds every writable tmpfs, so a full /tmp cannot reach the memory limit', () => {
		const mounts = args.flatMap((arg, at) => (arg === '--tmpfs' ? [args[at + 1]] : []));
		expect(mounts).toEqual([
			'/tmp:rw,noexec,nosuid,size=16m',
			'/var/tmp:rw,noexec,nosuid,size=1m',
			'/run:rw,noexec,nosuid,size=1m',
		]);
		expect(args[args.indexOf('--shm-size') + 1]).toBe('1m');
	});

	it('sets no resource limit unless asked', () => {
		expect(args).not.toContain('--memory');
		expect(args).not.toContain('--cpus');
	});

	it('limits memory (swap equal to it), processes and CPU when given a ceiling', () => {
		const limited = containerRunArgs('teleward-test', ['-version'], UPLOAD_CEILING);
		const pair = (flag: string) => limited[limited.indexOf(flag) + 1];
		expect(pair('--memory')).toBe('512m');
		expect(pair('--memory-swap')).toBe('512m');
		expect(pair('--pids-limit')).toBe('64');
		expect(pair('--cpus')).toBe('1');
	});
});

describe('encodeArgs', () => {
	it('writes baseline H.264 with a keyframe exactly every GOP, as fragmented MP4 on stdout', () => {
		const args = encodeArgs('360p');
		const after = (flag: string) => args[args.indexOf(flag) + 1];
		expect(after('-profile:v')).toBe('baseline');
		expect(after('-level')).toBe(RENDITION_PROFILES['360p'].level);
		expect(after('-g')).toBe('25');
		expect(after('-keyint_min')).toBe('25');
		expect(after('-sc_threshold')).toBe('0');
		expect(after('-movflags')).toBe('frag_keyframe+empty_moov+default_base_moof');
		expect(args.at(-1)).toBe('pipe:1');
	});
});

const read = (name: string) => readFileSync(new URL(`../../../deploy/${name}`, import.meta.url), 'utf8');

describe('the images that carry ffmpeg', () => {
	const digest = FFMPEG_IMAGE.split('@')[1];

	it.each(['stream-sim.Dockerfile', 'media-gateway.Dockerfile'])('%s copies ffmpeg from the pinned digest', (file) => {
		expect(read(file)).toContain(`FROM docker.io/mwader/static-ffmpeg:9.1@${digest} AS ffmpeg`);
		expect(read(file)).toContain('COPY --from=ffmpeg /ffmpeg /usr/local/bin/ffmpeg');
	});
});
