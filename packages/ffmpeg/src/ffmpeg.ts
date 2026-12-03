import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { Readable, Writable } from 'node:stream';
import type { Rendition } from '@teleward/media-protocol';

/**
 * ffmpeg always runs from this image, never from the host: the mise ffmpeg on macOS has no libx264 (issue 25).
 * The reference is the multi-arch index digest (linux/amd64 and linux/arm64) of `mwader/static-ffmpeg:9.1`, an
 * Alpine static build whose entrypoint is ffmpeg. `deploy/stream-sim.Dockerfile` copies the binary out of the same
 * digest; `ffmpeg.spec.ts` in stream-sim fails when the two drift apart.
 */
export const FFMPEG_IMAGE =
	'docker.io/mwader/static-ffmpeg@sha256:dd09509d8c2152bfa601c8c20e3dd166bde906d37951b9f7e8bbd922267f5ac9';

/** Where ffmpeg lives inside the stream-sim image (`deploy/stream-sim.Dockerfile`). */
export const BUNDLED_FFMPEG = '/usr/local/bin/ffmpeg';

/**
 * The container run flags. No network, no capabilities, a read-only root; a memory, process and CPU ceiling so one
 * hostile input cannot starve the host. ffmpeg reads stdin (when asked) and writes stdout, and nothing else.
 */
export function containerRunArgs(name: string, ffmpegArgs: readonly string[]): string[] {
	const run = ['run', '--rm', '-i', '--name', name];
	const sandbox = ['--network', 'none', '--cap-drop', 'all', '--security-opt', 'no-new-privileges', '--read-only'];
	const ceiling = ['--memory', '512m', '--pids-limit', '64', '--cpus', '1'];
	return [...run, ...sandbox, ...ceiling, FFMPEG_IMAGE, ...ffmpegArgs];
}

export interface FfmpegProcess {
	/** The container engine client or ffmpeg itself; the id a test checks for a leftover process. */
	pid: number | undefined;
	/** Bytes ffmpeg reads; undefined unless started with `stdin: 'pipe'`. */
	stdin: Writable | undefined;
	/** fragmented MP4, as ffmpeg writes it */
	stdout: Readable;
	/** Ends ffmpeg and removes its container. Idempotent. */
	stop(): void;
	/** Resolves when the process ended and its container is gone, whatever the reason. */
	exited: Promise<void>;
}

export interface RunFfmpegOptions {
	/** `container` runs the pinned image through `engine`; `binary` runs ffmpeg from the stream-sim image itself. */
	mode: 'container' | 'binary';
	engine: 'docker' | 'podman';
	/** A name that says who runs this, for example `stream-sim-bed-1-360p`; a random suffix makes it unique. */
	label: string;
	args: readonly string[];
	stdin: 'ignore' | 'pipe';
	/** Called with ffmpeg's stderr (a bounded excerpt) and with a spawn failure. Never the media. */
	onDiagnostic?: (message: string) => void;
}

const MAX_DIAGNOSTIC_CHARS = 500;

/** Starts ffmpeg as one child process. The caller owns stopping it, and `exited` says when nothing is left. */
export function runFfmpeg({ mode, engine, label, args, stdin, onDiagnostic }: RunFfmpegOptions): FfmpegProcess {
	const name = `teleward-${label}-${randomUUID().slice(0, 8)}`;
	const [command, commandArgs] =
		mode === 'container' ? [engine, containerRunArgs(name, args)] : [BUNDLED_FFMPEG, [...args]];
	// stdout and stderr are always pipes; only stdin varies, and `child.stdin` is null when it is ignored.
	const child = spawn(command, commandArgs, {
		stdio: [stdin, 'pipe', 'pipe'],
	}) as ChildProcessByStdio<Writable | null, Readable, Readable>;
	child.stderr.on('data', (chunk: Buffer) => onDiagnostic?.(chunk.toString().slice(0, MAX_DIAGNOSTIC_CHARS)));
	// Writing to a process that already ended must not crash the caller; the `exited` promise reports the end.
	child.stdin?.on('error', () => undefined);

	const removeContainer = (): Promise<void> =>
		mode === 'container'
			? new Promise<void>((resolve) => {
					// Killing the engine client can leave the container running; remove it by name as well. Removing
					// one that is already gone is harmless, so this may run twice.
					const rm = spawn(engine, ['rm', '--force', name], { stdio: 'ignore' });
					rm.once('error', () => resolve());
					rm.once('close', () => resolve());
				})
			: Promise.resolve();

	const ended = new Promise<void>((resolve) => {
		child.once('close', () => resolve());
		child.once('error', (error) => {
			onDiagnostic?.(`ffmpeg could not start: ${error.message}`);
			resolve();
		});
	});
	// The container is removed after the client ended too, so one that outlived a crashed client is not left behind.
	const exited = ended.then(removeContainer);

	return {
		pid: child.pid,
		stdin: child.stdin ?? undefined,
		stdout: child.stdout,
		exited,
		stop() {
			child.kill('SIGKILL');
			void removeContainer();
		},
	};
}

/**
 * What each Rendition looks like on the wire. One-second GOPs, so a late joiner waits at most one GOP and a Focus
 * swap lands within one GOP. 720p needs H.264 level 3.1: a 1280x720 frame is 3600 macroblocks, over level 3.0's limit
 * of 1620. Both stay Baseline, which Chromium, Firefox and WebKit decode (issue 25). A synthetic picture needs no
 * quality, so 720p uses `ultrafast` to keep eight encoders (four Beds, two Renditions) on a CI runner. A patient's
 * webcam is encoded as 360p, the Rendition every grid tile plays.
 */
export const RENDITION_PROFILES = {
	'360p': { width: 640, height: 360, fps: 25, gopSeconds: 1, level: '3.0', kbps: 500, preset: 'veryfast' },
	'720p': { width: 1280, height: 720, fps: 25, gopSeconds: 1, level: '3.1', kbps: 1500, preset: 'ultrafast' },
} as const satisfies Record<Rendition, object>;

/**
 * The output half of every ffmpeg command: H.264 Baseline with a keyframe exactly every GOP, written as fragmented MP4
 * to stdout. `frag_keyframe` cuts a fragment at every keyframe, so each `moof`+`mdat` pair is one GOP; `empty_moov`
 * puts the init segment first; `default_base_moof` makes the fragments self-contained for MSE. Baseline level 3.0 gives
 * the codec string `avc1.42C01E` and level 3.1 gives `avc1.42C01F`.
 */
export function encodeArgs(rendition: Rendition): string[] {
	const { fps, gopSeconds, level, kbps, preset } = RENDITION_PROFILES[rendition];
	const gop = String(fps * gopSeconds);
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
	return [...video, ...rate, ...keyframes, ...output];
}
