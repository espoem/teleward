import { containerRunArgs, encodeArgs, FFMPEG_IMAGE, RENDITION_PROFILES } from './ffmpeg.js';

describe('containerRunArgs', () => {
	const args = containerRunArgs('teleward-test', ['-version']);

	it('names the container and runs the pinned image with ffmpeg arguments after it', () => {
		expect(args.slice(0, 5)).toEqual(['run', '--rm', '-i', '--name', 'teleward-test']);
		expect(args.slice(args.indexOf(FFMPEG_IMAGE))).toEqual([FFMPEG_IMAGE, '-version']);
	});

	it('gives hostile input no network, no capabilities, a read-only root and a resource ceiling', () => {
		expect(args).toEqual(
			expect.arrayContaining(['--network', 'none', '--cap-drop', 'all', '--read-only', '--memory', '512m']),
		);
		expect(args).toEqual(expect.arrayContaining(['--pids-limit', '64', '--cpus', '1']));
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
