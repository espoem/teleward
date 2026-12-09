import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

// The built gateway as a real process, the way ECS and `pnpm start` run it: signal-handler preload, telemetry preload, then main.js.
const appDir = fileURLToPath(new URL('..', import.meta.url));
const SECRET = 'lifecycle-secret-'.padEnd(48, 'x');

async function freePort(): Promise<number> {
	const server = createServer().listen(0, '127.0.0.1');
	await once(server, 'listening');
	const { port } = server.address() as AddressInfo;
	server.close();
	await once(server, 'close');
	return port;
}

interface Run {
	child: ChildProcess;
	output(): string;
	exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

const slowLoad = fileURLToPath(new URL('support/slow-load.mjs', import.meta.url));

function start(env: Record<string, string | undefined>, slow: boolean): Run {
	const preloads = [
		'--import',
		'@teleward/runtime/lifecycle',
		...(slow ? ['--import', slowLoad] : []),
		'--import',
		'./dist/telemetry.js',
	];
	const child = spawn(process.execPath, [...preloads, 'dist/main.js'], {
		cwd: appDir,
		env: {
			PATH: process.env.PATH,
			MEDIA_INGEST_TOKEN: SECRET,
			COGNITO_ISSUER: 'http://127.0.0.1:1/eu-north-1_lifecycle',
			COGNITO_CLIENT_ID: 'lifecycle-client',
			...env,
		},
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	let text = '';
	child.stdout?.on('data', (chunk: Buffer) => (text += chunk.toString()));
	child.stderr?.on('data', (chunk: Buffer) => (text += chunk.toString()));
	const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
		child.once('exit', (code, signal) => resolve({ code, signal })),
	);
	return { child, output: () => text, exit };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitForOutput(run: Run, text: string): Promise<void> {
	for (let attempt = 0; !run.output().includes(text); attempt += 1) {
		if (attempt > 400) throw new Error(`never saw ${text} in: ${run.output()}`);
		await sleep(25);
	}
}

const running: Run[] = [];
const launched = (env: Record<string, string | undefined> = {}, slow = false) => {
	const run = start(env, slow);
	running.push(run);
	return run;
};
afterEach(() => {
	for (const run of running.splice(0)) run.child.kill('SIGKILL');
});

describe('the gateway process', () => {
	// Node needs a few tens of milliseconds to boot before any script runs, and no script can answer a signal before
	// that. These tests count from the moment the first preload (@teleward/runtime/lifecycle) has run, while module loading is blocked.
	it.each([50, 100, 150, 400])('drains and exits 0 when SIGTERM arrives %i ms into module loading', async (delay) => {
		const run = launched({ PORT: String(await freePort()) }, true);
		await waitForOutput(run, 'slow-load started');
		await sleep(delay);
		run.child.kill('SIGTERM');
		expect(await run.exit).toEqual({ code: 0, signal: null });
		expect(run.output()).not.toContain('failed to start');
	});

	it('drains and exits 0 when SIGTERM arrives while the gateway is starting to listen', async () => {
		const run = launched({ PORT: String(await freePort()) });
		await waitForOutput(run, '"listening"');
		run.child.kill('SIGTERM');
		expect(await run.exit).toEqual({ code: 0, signal: null });
	});

	it('exits 0 on SIGINT too, early or late', async () => {
		const run = launched({ PORT: String(await freePort()) }, true);
		await waitForOutput(run, 'slow-load started');
		run.child.kill('SIGINT');
		expect(await run.exit).toEqual({ code: 0, signal: null });
	});

	it.each([
		['no ingest secret', { MEDIA_INGEST_TOKEN: undefined }],
		['a whitespace-only ingest secret', { MEDIA_INGEST_TOKEN: ' '.repeat(40) }],
		['no Cognito client id', { COGNITO_CLIENT_ID: undefined }],
		['an invalid Cognito issuer', { COGNITO_ISSUER: 'not a url' }],
	])('reports %s through the shutdown path and exits 1, with no secret in the log', async (_name, env) => {
		const run = launched({ PORT: String(await freePort()), ...env });
		expect(await run.exit).toEqual({ code: 1, signal: null });
		expect(run.output()).toContain('media-gateway failed to start');
		expect(run.output()).not.toContain(SECRET);
	});

	it.each([
		['warns', {}, true],
		['stays quiet with one trusted proxy', { MEDIA_TRUST_PROXY: '1' }, false],
	])('in production %s about MEDIA_TRUST_PROXY', async (_name, extra, warns) => {
		const run = launched({ PORT: String(await freePort()), NODE_ENV: 'production', ...extra });
		await waitForOutput(run, '"listening"');
		expect(run.output().includes('MEDIA_TRUST_PROXY is 0 in production')).toBe(warns);
		run.child.kill('SIGTERM');
		expect(await run.exit).toEqual({ code: 0, signal: null });
	});

	it('exits 1 through the same path when the port is taken', async () => {
		const taken = createServer().listen(0, '127.0.0.1');
		await once(taken, 'listening');
		try {
			const run = launched({ PORT: String((taken.address() as AddressInfo).port) });
			expect(await run.exit).toEqual({ code: 1, signal: null });
			expect(run.output()).toContain('media-gateway failed to start');
		} finally {
			taken.close();
		}
	});

	it('flushes the spans of a request it served before it exits 0 on SIGTERM', async () => {
		const received: string[] = [];
		const collector: Server = createServer((request, response) => {
			request.resume();
			request.on('end', () => {
				received.push(request.url ?? '');
				response.end('{}');
			});
		}).listen(0, '127.0.0.1');
		await once(collector, 'listening');
		try {
			const port = await freePort();
			const run = launched({
				PORT: String(port),
				OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${(collector.address() as AddressInfo).port}`,
			});
			await waitForOutput(run, '"listening"');
			expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
			run.child.kill('SIGTERM');
			expect(await run.exit).toEqual({ code: 0, signal: null });
			expect(received).toContain('/v1/traces');
		} finally {
			collector.close();
		}
	});
});
