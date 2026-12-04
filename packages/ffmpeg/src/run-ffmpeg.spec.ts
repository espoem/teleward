import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureImage, runFfmpeg } from './ffmpeg.js';

// A stand-in for the container engine: `run` waits for input to end, `rm` does what the test says.
const engineScript = (rm: string) => `#!/bin/sh
case "$1" in
	rm) ${rm} ;;
	run) cat >/dev/null ;;
esac
`;

describe('runFfmpeg container cleanup', () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'fake-engine-'));
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	const start = (rm: string, removeTimeoutMs: number) => {
		const engineCommand = join(dir, 'engine');
		writeFileSync(engineCommand, engineScript(rm));
		chmodSync(engineCommand, 0o755);
		const messages: string[] = [];
		const process = runFfmpeg({
			mode: 'container',
			engine: 'docker',
			engineCommand,
			label: 'spec',
			args: ['-version'],
			stdin: 'pipe',
			removeTimeoutMs,
			onDiagnostic: (message) => messages.push(message),
		});
		return { process, messages };
	};

	it('gives up on a hung `rm --force` after the deadline and logs it', async () => {
		const { process, messages } = start('sleep 30', 200);
		const began = performance.now();
		process.stop();
		await process.exited;
		expect(performance.now() - began).toBeLessThan(5000);
		expect(messages.some((message) => message.includes('timed out after 200 ms'))).toBe(true);
	});

	it('logs a failed `rm --force` instead of swallowing it', async () => {
		const { process, messages } = start('exit 3', 5000);
		process.stop();
		await process.exited;
		expect(messages).toEqual([expect.stringContaining('exited with 3')]);
	});

	it('logs nothing when the removal succeeds', async () => {
		const { process, messages } = start('exit 0', 5000);
		process.stop();
		await process.exited;
		expect(messages).toEqual([]);
	});

	it('bounds the diagnostic lines a chatty ffmpeg can produce', async () => {
		const engineCommand = join(dir, 'chatty');
		writeFileSync(
			engineCommand,
			'#!/bin/sh\n[ "$1" = run ] && { i=0; while [ $i -lt 100 ]; do echo "line $i" >&2; sleep 0.01; i=$((i+1)); done; }\nexit 0\n',
		);
		chmodSync(engineCommand, 0o755);
		const messages: string[] = [];
		const process = runFfmpeg({
			mode: 'container',
			engine: 'docker',
			engineCommand,
			label: 'chatty',
			args: [],
			stdin: 'ignore',
			onDiagnostic: (message) => messages.push(message),
		});
		await process.exited;
		expect(messages.length).toBeLessThanOrEqual(21);
		expect(messages.at(-1)).toBe('further ffmpeg output suppressed');
	});
});

describe('ensureImage', () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'fake-engine-'));
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));
	const engine = (script: string) => {
		const path = join(dir, 'engine');
		writeFileSync(path, `#!/bin/sh\n${script}\n`);
		chmodSync(path, 0o755);
		return path;
	};

	it('does not pull an image the engine already has', async () => {
		const path = engine('[ "$1 $2" = "image inspect" ] && exit 0\nexit 9');
		expect(await ensureImage('docker', 5000, path)).toBe('present');
	});

	it('pulls a missing image', async () => {
		const path = engine('[ "$1" = image ] && exit 1\n[ "$1" = pull ] && exit 0\nexit 9');
		expect(await ensureImage('docker', 5000, path)).toBe('pulled');
	});

	it('reports a failed pull, and a pull that hangs, without throwing', async () => {
		expect(await ensureImage('docker', 5000, engine('exit 1'))).toBe('failed');
		const began = performance.now();
		expect(await ensureImage('docker', 300, engine('[ "$1" = image ] && exit 1\nsleep 30'))).toBe('failed');
		expect(performance.now() - began).toBeLessThan(5000);
		expect(await ensureImage('docker', 300, join(dir, 'missing'))).toBe('failed');
	});
});
