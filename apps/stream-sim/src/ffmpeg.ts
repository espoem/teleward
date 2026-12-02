import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { Rendition, StreamId } from '@teleward/media-protocol';
import type { Logger } from 'pino';

/**
 * ffmpeg always runs from this image, never from the host: the mise ffmpeg on macOS has no libx264 (issue 25).
 * The reference is the multi-arch index digest (linux/amd64 and linux/arm64) of `mwader/static-ffmpeg:9.1`, an
 * Alpine static build whose entrypoint is ffmpeg. `deploy/stream-sim.Dockerfile` copies the binary out of the same
 * digest; `ffmpeg.spec.ts` fails when the two drift apart.
 */
export const FFMPEG_IMAGE =
	'docker.io/mwader/static-ffmpeg@sha256:dd09509d8c2152bfa601c8c20e3dd166bde906d37951b9f7e8bbd922267f5ac9';

/** Where ffmpeg lives inside the stream-sim image (`deploy/stream-sim.Dockerfile`). */
export const BUNDLED_FFMPEG = '/usr/local/bin/ffmpeg';

/**
 * What each Rendition of a synthetic Bed looks like. One-second GOPs, so a late joiner waits at most one GOP and a
 * Focus swap lands within one GOP. 720p needs H.264 level 3.1: a 1280x720 frame is 3600 macroblocks, over level
 * 3.0's limit of 1620. Both stay Baseline, which Chromium, Firefox and WebKit decode (issue 25). The synthetic
 * picture needs no quality, so 720p uses `ultrafast` to keep eight encoders (four Beds, two Renditions) on a CI runner.
 */
export const RENDITION_PROFILES = {
	'360p': { width: 640, height: 360, fps: 25, gopSeconds: 1, level: '3.0', kbps: 500, preset: 'veryfast' },
	'720p': { width: 1280, height: 720, fps: 25, gopSeconds: 1, level: '3.1', kbps: 1500, preset: 'ultrafast' },
} as const satisfies Record<Rendition, object>;

/**
 * ffmpeg arguments for one Rendition of one synthetic Stream, written once. `frag_keyframe` cuts a fragment at every
 * keyframe, so each `moof`+`mdat` pair is one GOP; `empty_moov` puts the init segment first; `default_base_moof`
 * makes the fragments self-contained for MSE. Baseline level 3.0 gives the codec string `avc1.42C01E` and level 3.1
 * gives `avc1.42C01F`.
 */
export function ffmpegArgs(rendition: Rendition = '360p'): string[] {
	const { width, height, fps, gopSeconds, level, kbps, preset } = RENDITION_PROFILES[rendition];
	const gop = String(fps * gopSeconds);
	const input = [
		'-hide_banner',
		'-loglevel',
		'error',
		'-re',
		'-f',
		'lavfi',
		'-i',
		`testsrc2=size=${width}x${height}:rate=${fps}`,
	];
	// Video only. Baseline profile plays everywhere; the bitrate fits a ward uplink.
	const video = ['-an', '-c:v', 'libx264', '-profile:v', 'baseline', '-level', level, '-pix_fmt', 'yuv420p'];
	const rate = [
		'-preset',
		preset,
		'-tune',
		'zerolatency',
		'-b:v',
		`${kbps}k`,
		'-maxrate',
		`${Math.round(kbps * 1.2)}k`,
		'-bufsize',
		`${kbps * 2}k`,
	];
	// A keyframe exactly every GOP, and never earlier.
	const keyframes = ['-g', gop, '-keyint_min', gop, '-sc_threshold', '0'];
	const output = [
		'-f',
		'mp4',
		'-movflags',
		'frag_keyframe+empty_moov+default_base_moof',
		'-flush_packets',
		'1',
		'pipe:1',
	];
	return [...input, ...video, ...rate, ...keyframes, ...output];
}

export interface FfmpegProcess {
	/** fragmented MP4, as ffmpeg writes it */
	stdout: Readable;
	/** Ends ffmpeg. Idempotent. */
	stop(): void;
	/** Resolves when the process ended, whatever the reason. */
	exited: Promise<void>;
}

export type SpawnFfmpeg = (streamId: StreamId, rendition: Rendition) => FfmpegProcess;

export interface FfmpegOptions {
	/** `container` runs the pinned image through `engine`; `binary` runs ffmpeg from the stream-sim image itself. */
	mode: 'container' | 'binary';
	engine: 'docker' | 'podman';
	logger: Logger;
}

/** The container run flags: no network, no capabilities, a read-only root. ffmpeg only writes to stdout. */
export function containerRunArgs(name: string, rendition: Rendition = '360p'): string[] {
	const run = ['run', '--rm', '-i', '--name', name];
	const sandbox = ['--network', 'none', '--cap-drop', 'all', '--security-opt', 'no-new-privileges', '--read-only'];
	return [...run, ...sandbox, FFMPEG_IMAGE, ...ffmpegArgs(rendition)];
}

export function createFfmpegSpawner({ mode, engine, logger }: FfmpegOptions): SpawnFfmpeg {
	return (streamId, rendition) => {
		const name = `teleward-stream-sim-${streamId}-${rendition}-${randomUUID().slice(0, 8)}`;
		const [command, args] =
			mode === 'container' ? [engine, containerRunArgs(name, rendition)] : [BUNDLED_FFMPEG, ffmpegArgs(rendition)];
		const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
		child.stderr.on('data', (chunk: Buffer) =>
			logger.warn({ streamId, rendition, ffmpeg: chunk.toString().slice(0, 500) }, 'ffmpeg'),
		);
		const exited = new Promise<void>((resolve) => {
			child.once('close', () => resolve());
			child.once('error', (error) => {
				logger.error({ err: error, command }, 'ffmpeg could not start');
				resolve();
			});
		});
		return {
			stdout: child.stdout,
			exited,
			stop() {
				child.kill('SIGTERM');
				// Killing the engine client can leave the container running; remove it by name as well.
				if (mode === 'container')
					spawn(engine, ['rm', '--force', name], { stdio: 'ignore' }).on('error', () => undefined);
			},
		};
	};
}
