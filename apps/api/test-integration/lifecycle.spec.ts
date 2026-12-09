import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { TELEWARD_MIGRATIONS_ADVISORY_LOCK_KEY } from '../src/infrastructure/persistence/database.js';
import { createTestDatabase, type TestDatabase } from './support/database.js';

// The built api as a real process, the way ECS and `pnpm start` run it: lifecycle preload, telemetry preload, main.js.
const appDir = fileURLToPath(new URL('..', import.meta.url));
const slowLoad = fileURLToPath(new URL('support/slow-load.mjs', import.meta.url));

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

function start(databaseUrl: string, env: Record<string, string>, slow: boolean): Run {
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
			DATABASE_URL: databaseUrl,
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
		if (attempt > 800) throw new Error(`never saw ${text} in: ${run.output()}`);
		await sleep(25);
	}
}

let database: TestDatabase;
const running: Run[] = [];
const launched = async (env: Record<string, string> = {}, slow = false) => {
	const run = start(database.connectionUri, { PORT: String(await freePort()), ...env }, slow);
	running.push(run);
	return run;
};

beforeAll(async () => {
	database = await createTestDatabase('lifecycle');
});
afterEach(() => {
	for (const run of running.splice(0)) run.child.kill('SIGKILL');
});
afterAll(async () => {
	await database?.drop();
});

describe('the api process', () => {
	// Node needs a few tens of milliseconds to boot before any script runs, and no script can answer a signal before
	// that. These tests count from the moment the first preload (@teleward/runtime/lifecycle) has run, while module loading is blocked.
	it.each([50, 100, 400])('drains and exits 0 when SIGTERM arrives %i ms into module loading', async (delay) => {
		const run = await launched({}, true);
		await waitForOutput(run, 'slow-load started');
		await sleep(delay);
		run.child.kill('SIGTERM');
		expect(await run.exit).toEqual({ code: 0, signal: null });
		expect(run.output()).not.toContain('Failed to run');
	});

	it('exits 0 on SIGINT during module loading too', async () => {
		const run = await launched({}, true);
		await waitForOutput(run, 'slow-load started');
		run.child.kill('SIGINT');
		expect(await run.exit).toEqual({ code: 0, signal: null });
	});

	it('exits 0 on SIGTERM during startup migrations that wait for the advisory lock', async () => {
		const holder = new Client({ connectionString: database.connectionUri });
		await holder.connect();
		await holder.query('SELECT pg_advisory_lock($1::bigint)', [TELEWARD_MIGRATIONS_ADVISORY_LOCK_KEY.toString()]);
		try {
			const run = await launched({ AUTO_MIGRATE: 'true' });
			await waitForOutput(run, 'Applying migrations on startup');
			await sleep(100);
			run.child.kill('SIGTERM');
			expect(await run.exit).toEqual({ code: 0, signal: null });
		} finally {
			await holder.end();
		}
	});

	it('drains and exits 0 on SIGTERM while serving', async () => {
		const run = await launched();
		await waitForOutput(run, 'api listening on');
		run.child.kill('SIGTERM');
		expect(await run.exit).toEqual({ code: 0, signal: null });
	});
});
