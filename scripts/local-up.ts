// One-command local Teleward stack launcher: `pnpm local:up`.
// Brings up Postgres/floci/OTEL LGTM, bootstraps Cognito if needed, builds missing dist artifacts,
// runs migrations + rich local seed, auto-selects a free API port (3000 -> 3010), and starts
// api, media-gateway, stream-sim (4 beds, 360p+720p), and web with clean SIGINT/SIGTERM teardown.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localDatabaseConfig } from './local-database.ts';
import { seedLocalDatabase } from './local-seed.ts';

export type ContainerEngine = 'podman' | 'docker';

export function detectContainerEngine(platform: NodeJS.Platform, envEngine?: string): ContainerEngine {
	if (envEngine === 'podman' || envEngine === 'docker') return envEngine;
	return platform === 'darwin' ? 'podman' : 'docker';
}

export async function isPortFree(port: number, host = '127.0.0.1'): Promise<boolean> {
	return new Promise((resolve) => {
		const server = createServer();
		server.once('error', () => resolve(false));
		server.once('listening', () => {
			server.close(() => resolve(true));
		});
		server.listen(port, host);
	});
}

export async function resolveApiPort(
	checkPortFree: (port: number) => Promise<boolean> = isPortFree,
	preferred = 3000,
	fallback = 3010,
): Promise<number> {
	if (await checkPortFree(preferred)) return preferred;
	if (await checkPortFree(fallback)) return fallback;
	throw new Error(`Both preferred API port ${preferred} and fallback port ${fallback} are already in use.`);
}

export interface LocalUpEnvOptions {
	apiPort: number;
	mediaPort: number;
	engine: ContainerEngine;
	ingestToken: string;
	triageSecret: string;
	baseEnv: NodeJS.ProcessEnv;
}

export interface LocalUpEnvSet {
	api: NodeJS.ProcessEnv;
	mediaGateway: NodeJS.ProcessEnv;
	streamSim: NodeJS.ProcessEnv;
	web: NodeJS.ProcessEnv;
}

export function buildLocalUpEnv(opts: LocalUpEnvOptions): LocalUpEnvSet {
	const otlpEndpoint = opts.baseEnv['OTEL_EXPORTER_OTLP_ENDPOINT'] ?? 'http://localhost:4318';
	return {
		api: {
			...opts.baseEnv,
			PORT: String(opts.apiPort),
			AUTO_MIGRATE: 'true',
			OTEL_EXPORTER_OTLP_ENDPOINT: otlpEndpoint,
			TRIAGE_PROPOSAL_SECRET: opts.baseEnv['TRIAGE_PROPOSAL_SECRET'] ?? opts.triageSecret,
		},
		mediaGateway: {
			...opts.baseEnv,
			PORT: String(opts.mediaPort),
			CONTAINER_ENGINE: opts.engine,
			MEDIA_API_URL: `http://127.0.0.1:${opts.apiPort}`,
			MEDIA_INGEST_TOKEN: opts.ingestToken,
		},
		streamSim: {
			...opts.baseEnv,
			CONTAINER_ENGINE: opts.engine,
			GATEWAY_URL: `ws://127.0.0.1:${opts.mediaPort}`,
			STREAM_IDS: opts.baseEnv['STREAM_IDS'] ?? 'bed-1,bed-2,bed-3,bed-4',
			RENDITIONS: opts.baseEnv['RENDITIONS'] ?? '360p,720p',
			STREAM_SIM_DISTINCT: opts.baseEnv['STREAM_SIM_DISTINCT'] ?? 'true',
			MEDIA_INGEST_TOKEN: opts.ingestToken,
		},
		web: {
			...opts.baseEnv,
			DIRECTORY_API_URL: `http://localhost:${opts.apiPort}`,
			VITE_MEDIA_GATEWAY_URL: `ws://127.0.0.1:${opts.mediaPort}`,
		},
	};
}

const BUILD_ARTIFACTS = [
	{ project: 'runtime', entrypoint: 'packages/runtime/dist/lifecycle.js' },
	{ project: 'api', entrypoint: 'apps/api/dist/main.js' },
	{ project: 'media-gateway', entrypoint: 'apps/media-gateway/dist/main.js' },
	{ project: 'stream-sim', entrypoint: 'apps/stream-sim/dist/main.js' },
] as const;

export function missingBuildArtifacts(rootDir: string, fileExists: (path: string) => boolean = existsSync): string[] {
	return BUILD_ARTIFACTS.filter(({ entrypoint }) => !fileExists(join(rootDir, entrypoint))).map(
		({ project }) => project,
	);
}

export async function waitForHealth(
	url: string,
	timeoutMs = 45_000,
	intervalMs = 400,
	fetcher: typeof fetch = fetch,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	let lastError = 'no response';
	while (Date.now() < deadline) {
		try {
			const res = await fetcher(url);
			if (res.ok) return;
			lastError = `HTTP ${res.status}`;
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
		}
		await new Promise((resolve) => setTimeout(resolve, intervalMs));
	}
	throw new Error(`Timed out waiting for ${url} (${lastError})`);
}

function runStep(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): void {
	const result = spawnSync(command, args, { cwd, env, stdio: 'inherit' });
	if (result.status !== 0) {
		throw new Error(`Command failed (${result.status}): ${command} ${args.join(' ')}`);
	}
}

async function main(): Promise<void> {
	const rootDir = fileURLToPath(new URL('..', import.meta.url));
	const engine = detectContainerEngine(process.platform, process.env['CONTAINER_ENGINE']);
	const mediaPort = Number(process.env['MEDIA_GATEWAY_PORT'] ?? '8090');
	const databaseUrl =
		process.env['DATABASE_URL'] ?? 'postgresql://teleward:teleward_local_password@localhost:5432/teleward';
	// Guard before starting compose or spawning api with AUTO_MIGRATE=true.
	localDatabaseConfig(databaseUrl);

	console.log(`[local:up] Starting compose stack via ${engine}...`);
	runStep(engine, ['compose', 'up', '-d', '--wait'], rootDir, process.env);

	const envLocalPath = join(rootDir, '.env.local');
	if (!existsSync(envLocalPath)) {
		console.log('[local:up] Bootstrapping local Cognito identity (.env.local)...');
		runStep('pnpm', ['identity:bootstrap'], rootDir, process.env);
	}
	process.loadEnvFile(envLocalPath);
	const resolvedDatabaseUrl = process.env['DATABASE_URL'] ?? databaseUrl;
	localDatabaseConfig(resolvedDatabaseUrl);

	const toBuild = missingBuildArtifacts(rootDir);
	if (toBuild.length > 0) {
		console.log(`[local:up] Building missing artifacts: ${toBuild.join(', ')}...`);
		runStep('pnpm', ['exec', 'nx', 'run-many', '-t', 'build', '-p', ...toBuild, '--skip-nx-cache'], rootDir, {
			...process.env,
			CI: 'true',
			NX_NO_CLOUD: 'true',
		});
	}

	const apiPort = await resolveApiPort();
	if (apiPort !== 3000) {
		console.log(`[local:up] Port 3000 is busy; binding api to fallback port ${apiPort}.`);
	}

	const ingestToken = randomBytes(24).toString('hex');
	const triageSecret = randomBytes(24).toString('hex');
	const envs = buildLocalUpEnv({
		apiPort,
		mediaPort,
		engine,
		ingestToken,
		triageSecret,
		baseEnv: process.env,
	});

	const children: ChildProcess[] = [];
	let shuttingDown = false;
	const shutdown = (signal: NodeJS.Signals) => {
		if (shuttingDown) return;
		shuttingDown = true;
		console.log(`\n[local:up] Received ${signal}, stopping all services...`);
		for (const child of children) {
			if (!child.killed) child.kill('SIGTERM');
		}
	};
	process.once('SIGINT', () => shutdown('SIGINT'));
	process.once('SIGTERM', () => shutdown('SIGTERM'));

	const spawnService = (name: string, cmd: string, args: string[], env: NodeJS.ProcessEnv): ChildProcess => {
		const child = spawn(cmd, args, { cwd: rootDir, env, stdio: 'inherit' });
		child.once('exit', (code, signal) => {
			if (!shuttingDown && code !== 0) {
				console.error(`[local:up] ${name} exited unexpectedly (code=${code}, signal=${signal})`);
				shutdown('SIGTERM');
				process.exitCode = 1;
			}
		});
		children.push(child);
		return child;
	};

	try {
		spawnService(
			'api',
			process.execPath,
			[
				'--env-file=.env.local',
				'--import',
				'./packages/runtime/dist/lifecycle.js',
				'--import',
				'./apps/api/dist/telemetry.js',
				'apps/api/dist/main.js',
			],
			envs.api,
		);
		await waitForHealth(`http://127.0.0.1:${apiPort}/health`);

		const patientSubject = process.env['E2E_PATIENT_SUB'];
		if (!patientSubject) throw new Error('E2E_PATIENT_SUB missing from .env.local');
		console.log('[local:up] Seeding local database...');
		const { inserted } = await seedLocalDatabase(resolvedDatabaseUrl, patientSubject);
		console.log('[local:up] Seed result:', JSON.stringify(inserted));

		spawnService(
			'media-gateway',
			process.execPath,
			[
				'--env-file=.env.local',
				'--import',
				'./packages/runtime/dist/lifecycle.js',
				'--import',
				'./apps/media-gateway/dist/telemetry.js',
				'apps/media-gateway/dist/main.js',
			],
			envs.mediaGateway,
		);
		await waitForHealth(`http://127.0.0.1:${mediaPort}/ready`);

		spawnService('stream-sim', process.execPath, ['apps/stream-sim/dist/main.js'], envs.streamSim);
		spawnService('web', 'pnpm', ['--filter', '@teleward/web', 'dev'], envs.web);
		await waitForHealth('http://localhost:5173/');

		console.log('\n[local:up] Teleward is ready:');
		console.log('  Web UI:        http://localhost:5173');
		console.log(`  API Health:    http://localhost:${apiPort}/health`);
		console.log(`  Media Gateway: http://127.0.0.1:${mediaPort}/health`);
		console.log('  Grafana LGTM:  http://localhost:3001 (admin / admin)');
		console.log(
			'  Accounts:      doctor@teleward.local | nurse@teleward.local | patient@teleward.local (TelewardLocal1!)',
		);
		console.log('  Press Ctrl+C to stop all local services.');

		await Promise.all(
			children.map(
				(child) =>
					new Promise<void>((resolve) => {
						child.once('exit', () => resolve());
					}),
			),
		);
	} catch (error) {
		shutdown('SIGTERM');
		throw error;
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	main().catch((error) => {
		console.error('[local:up] Failed:', error);
		process.exitCode = 1;
	});
}
