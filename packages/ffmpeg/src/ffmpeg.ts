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

/** Nobody: a numeric uid:gid that exists in no image and owns nothing, so ffmpeg never runs as root. */
export const SANDBOX_USER = '65534:65534';

/** A memory, process and CPU ceiling for one container. Without one the container may use what the host has. */
export interface ResourceCeiling {
	memory: string;
	pids: number;
	cpus: number;
}

/** What the gateway gives an upload: one hostile patient recording must not starve the host. */
export const UPLOAD_CEILING: ResourceCeiling = { memory: '512m', pids: 64, cpus: 1 };

/**
 * The container run flags. Not root (`--user`), no network, no capabilities, a read-only root and no new privileges.
 * ffmpeg reads stdin (when asked) and writes stdout, and nothing else. With a `ceiling` the container also has a
 * memory limit (swap equal to it, so the limit is real), a process limit and a CPU limit. stream-sim runs trusted
 * synthetic input and sets none, so its 720p encoders are never throttled.
 */
export function containerRunArgs(name: string, ffmpegArgs: readonly string[], ceiling?: ResourceCeiling): string[] {
	const run = ['run', '--rm', '-i', '--name', name];
	const sandbox = [
		'--user',
		SANDBOX_USER,
		'--network',
		'none',
		'--cap-drop',
		'ALL',
		'--security-opt',
		'no-new-privileges',
		'--read-only',
		// Podman mounts writable tmpfs at these paths even with --read-only, and a full tmpfs counts against the memory
		// limit (an OOM kill). ffmpeg writes only to stdout, so each is small, and Docker gets the same bounds.
		'--tmpfs',
		'/tmp:rw,noexec,nosuid,size=16m',
		'--tmpfs',
		'/var/tmp:rw,noexec,nosuid,size=1m',
		'--tmpfs',
		'/run:rw,noexec,nosuid,size=1m',
		'--shm-size',
		'1m',
	];
	const limits = ceiling
		? [
				'--memory',
				ceiling.memory,
				'--memory-swap',
				ceiling.memory,
				'--pids-limit',
				String(ceiling.pids),
				'--cpus',
				String(ceiling.cpus),
			]
		: [];
	return [...run, ...sandbox, ...limits, FFMPEG_IMAGE, ...ffmpegArgs];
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
	/** Resolves when the process ended and its container was removed or the removal was given up on (and logged). */
	exited: Promise<void>;
}

export interface RunFfmpegOptions {
	/** `container` runs the pinned image through `engine`; `binary` runs ffmpeg from the stream-sim image itself. */
	mode: 'container' | 'binary';
	engine: 'docker' | 'podman';
	/** The engine's executable when it is not `engine` on the PATH. Tests put a stub here. */
	engineCommand?: string;
	/** A name that says who runs this, for example `stream-sim-bed-1-360p`; a random suffix makes it unique. */
	label: string;
	args: readonly string[];
	stdin: 'ignore' | 'pipe';
	/** Container limits; none by default. */
	ceiling?: ResourceCeiling;
	/** How long `rm --force` may take before it is killed and logged. */
	removeTimeoutMs?: number;
	/** Called with ffmpeg's stderr (a bounded excerpt), a spawn failure and a failed removal. Never the media. */
	onDiagnostic?: (message: string) => void;
}

const MAX_DIAGNOSTIC_CHARS = 500;
/** ffmpeg stderr can carry text from a hostile file's metadata, and a hostile file can keep it talking. */
const MAX_DIAGNOSTICS = 20;
export const DEFAULT_REMOVE_TIMEOUT_MS = 5000;

/**
 * Starts ffmpeg as one child process. The caller owns stopping it, and `exited` says when nothing is left.
 *
 * `stop()` sends SIGKILL on purpose: the process reads untrusted bytes, so it gets no chance to finish a write, and
 * `rm --force` removes the container whatever the engine client does. stream-sim used SIGTERM before this package; its
 * synthetic Stream has nothing to flush, so the change is harmless there.
 */
export function runFfmpeg({
	mode,
	engine,
	engineCommand,
	label,
	args,
	stdin,
	ceiling,
	removeTimeoutMs = DEFAULT_REMOVE_TIMEOUT_MS,
	onDiagnostic,
}: RunFfmpegOptions): FfmpegProcess {
	const name = `teleward-${label}-${randomUUID().slice(0, 8)}`;
	const executable = engineCommand ?? engine;
	const [command, commandArgs] =
		mode === 'container' ? [executable, containerRunArgs(name, args, ceiling)] : [BUNDLED_FFMPEG, [...args]];
	// stdout and stderr are always pipes; only stdin varies, and `child.stdin` is null when it is ignored.
	const child = spawn(command, commandArgs, {
		stdio: [stdin, 'pipe', 'pipe'],
	}) as ChildProcessByStdio<Writable | null, Readable, Readable>;
	let diagnostics = 0;
	const report = (message: string) => {
		diagnostics += 1;
		if (diagnostics <= MAX_DIAGNOSTICS) onDiagnostic?.(message.slice(0, MAX_DIAGNOSTIC_CHARS));
		else if (diagnostics === MAX_DIAGNOSTICS + 1) onDiagnostic?.('further ffmpeg output suppressed');
	};
	child.stderr.on('data', (chunk: Buffer) => report(chunk.toString()));
	// Writing to a process that already ended must not crash the caller; the `exited` promise reports the end.
	child.stdin?.on('error', () => undefined);

	// Killing the engine client can leave the container running, so it is removed by name as well. Removing one that is
	// already gone is harmless, so this may run twice. The engine may hang: the removal is killed after a deadline, and
	// a failed or timed-out removal is logged, never swallowed.
	let removal: Promise<void> | undefined;
	const removeContainer = (): Promise<void> => {
		if (mode !== 'container') return Promise.resolve();
		return new Promise<void>((resolve) => {
			const rm = spawn(executable, ['rm', '--force', name], { stdio: 'ignore' });
			const deadline = setTimeout(() => {
				rm.kill('SIGKILL');
				report(`removing container ${name} timed out after ${removeTimeoutMs} ms`);
			}, removeTimeoutMs);
			rm.once('error', (error) => {
				clearTimeout(deadline);
				report(`removing container ${name} failed: ${error.message}`);
				resolve();
			});
			rm.once('close', (code, signal) => {
				clearTimeout(deadline);
				// A container that is already gone makes `rm --force` succeed, so any other exit is a real failure.
				if (code !== 0 && signal === null) report(`removing container ${name} exited with ${code}`);
				resolve();
			});
		});
	};

	const ended = new Promise<void>((resolve) => {
		child.once('close', () => resolve());
		child.once('error', (error) => {
			report(`ffmpeg could not start: ${error.message}`);
			resolve();
		});
	});
	// The container is removed after the client ended too, so one that outlived a crashed client is not left behind.
	const exited = ended.then(() => (removal ??= removeContainer()));

	return {
		pid: child.pid,
		stdin: child.stdin ?? undefined,
		stdout: child.stdout,
		exited,
		stop() {
			child.kill('SIGKILL');
			removal ??= removeContainer();
		},
	};
}

/** Runs one engine command and reports its exit code (undefined when it could not start or was killed at the deadline). */
function runEngine(
	command: string,
	args: string[],
	timeoutMs: number,
	signal?: AbortSignal,
): Promise<number | undefined> {
	return new Promise((resolve) => {
		// `signal` kills the child when it aborts (the gateway is shutting down), so a pull never outlives its caller.
		const child = spawn(command, args, { stdio: 'ignore', signal });
		const deadline = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
		child.once('error', () => {
			clearTimeout(deadline);
			resolve(undefined);
		});
		child.once('close', (code) => {
			clearTimeout(deadline);
			resolve(code ?? undefined);
		});
	});
}

/**
 * Makes sure the pinned image is on this machine, so the first upload does not pay for the pull inside its first-fragment
 * deadline. `present` when the engine already has it, `pulled` after a pull, `failed` when neither worked (offline, no
 * engine, or the pull ran past `timeoutMs`); the caller logs `failed` and carries on, because an upload then fails visibly.
 */
export async function ensureImage(
	engine: 'docker' | 'podman',
	timeoutMs: number,
	engineCommand: string = engine,
	signal?: AbortSignal,
): Promise<'present' | 'pulled' | 'failed'> {
	if ((await runEngine(engineCommand, ['image', 'inspect', FFMPEG_IMAGE], timeoutMs, signal)) === 0) return 'present';
	return (await runEngine(engineCommand, ['pull', '--quiet', FFMPEG_IMAGE], timeoutMs, signal)) === 0
		? 'pulled'
		: 'failed';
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
