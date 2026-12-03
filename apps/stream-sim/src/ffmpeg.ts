import {
	BUNDLED_FFMPEG,
	containerRunArgs as sandboxedRunArgs,
	encodeArgs,
	FFMPEG_IMAGE,
	RENDITION_PROFILES,
	runFfmpeg,
	type FfmpegProcess as RunningFfmpeg,
} from '@teleward/ffmpeg';
import type { Rendition, StreamId } from '@teleward/media-protocol';
import type { Logger } from 'pino';

export { BUNDLED_FFMPEG, FFMPEG_IMAGE, RENDITION_PROFILES };

/** What the producer needs of ffmpeg: its output, a way to end it, and when it ended. */
export type FfmpegProcess = Pick<RunningFfmpeg, 'stdout' | 'stop' | 'exited'>;

/**
 * ffmpeg arguments for one Rendition of one synthetic Stream, written once. `frag_keyframe` cuts a fragment at every
 * keyframe, so each `moof`+`mdat` pair is one GOP; `empty_moov` puts the init segment first; `default_base_moof`
 * makes the fragments self-contained for MSE. Baseline level 3.0 gives the codec string `avc1.42C01E` and level 3.1
 * gives `avc1.42C01F`.
 */
export function ffmpegArgs(rendition: Rendition = '360p'): string[] {
	const { width, height, fps } = RENDITION_PROFILES[rendition];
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
	return [...input, ...encodeArgs(rendition)];
}

export type SpawnFfmpeg = (streamId: StreamId, rendition: Rendition) => FfmpegProcess;

export interface FfmpegOptions {
	/** `container` runs the pinned image through `engine`; `binary` runs ffmpeg from the stream-sim image itself. */
	mode: 'container' | 'binary';
	engine: 'docker' | 'podman';
	logger: Logger;
}

/** The container run arguments for one Rendition: the shared sandbox flags around `ffmpegArgs`. */
export const containerRunArgs = (name: string, rendition: Rendition = '360p'): string[] =>
	sandboxedRunArgs(name, ffmpegArgs(rendition));

export function createFfmpegSpawner({ mode, engine, logger }: FfmpegOptions): SpawnFfmpeg {
	return (streamId, rendition) =>
		runFfmpeg({
			mode,
			engine,
			label: `stream-sim-${streamId}-${rendition}`,
			args: ffmpegArgs(rendition),
			stdin: 'ignore',
			onDiagnostic: (ffmpeg) => logger.warn({ streamId, rendition, ffmpeg }, 'ffmpeg'),
		});
}
