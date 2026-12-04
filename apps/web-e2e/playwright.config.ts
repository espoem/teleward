import { randomBytes } from 'node:crypto';
import { defineConfig, devices, type PlaywrightTestConfig } from '@playwright/test';
import { apiUrl, loadEnv, remote } from './support/env.ts';

// Loads `.env.local` into process.env, which the web servers below inherit.
loadEnv();

// `nx run web-e2e:e2e-media` sets E2E_MEDIA=1: the live-tile spec runs in all three engines against the real media
// path (stream-sim with ffmpeg in a container, media-gateway, web), without the api and PostgreSQL.
const media = process.env.E2E_MEDIA === '1';
// The producer secret is new on every run and never leaves the two processes that need it.
process.env.MEDIA_INGEST_TOKEN ??= randomBytes(24).toString('hex');
// The AI triage assistant talks to a recorded OpenRouter stub, never to the real service (ADR 0014). The key below is
// a placeholder the stub ignores; the api's own OPENROUTER_API_KEY from the shell is replaced, so a real key never
// reaches a test.
const openRouterStubPort = process.env.E2E_OPENROUTER_STUB_PORT ?? '4610';
const mediaGatewayUrl = 'ws://127.0.0.1:8090';
// Another worktree may hold 5173: WEB_PORT moves the dev server (bootstrap the identity with the matching WEB_ORIGIN).
const webOrigin = `http://localhost:${process.env.WEB_PORT ?? '5173'}`;

const web = {
	command: 'pnpm exec react-router dev',
	cwd: '../web',
	url: webOrigin,
	reuseExistingServer: !process.env.CI,
	timeout: 120_000,
	// The web dev server proxies to the api, and its server-side rendering reads the Directory from it.
	env: { VITE_MEDIA_GATEWAY_URL: mediaGatewayUrl, API_PROXY_TARGET: apiUrl, DIRECTORY_API_URL: apiUrl },
};

const apiServers: NonNullable<PlaywrightTestConfig['webServer']> = [
	{
		command: 'node ../api/test-integration/support/openrouter-stub.ts',
		env: { E2E_OPENROUTER_STUB_PORT: openRouterStubPort },
		url: `http://127.0.0.1:${openRouterStubPort}/health`,
		reuseExistingServer: false,
		timeout: 30_000,
		gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
	},
	{
		// `nx run web-e2e:e2e` builds the api first.
		// --env-file gives the api the COGNITO_* settings the bootstrap wrote, the same way locally and in CI.
		command: 'node --env-file=../../.env.local --import ./dist/lifecycle.js --import ./dist/telemetry.js dist/main.js',
		cwd: '../api',
		// AUTO_MIGRATE applies the migrations on start, the way a deployment does, so the first request finds its tables.
		env: {
			...(process.env as Record<string, string>),
			AUTO_MIGRATE: 'true',
			PORT: new URL(apiUrl).port || '3000',
			OPENROUTER_API_KEY: 'e2e-stub-key-not-a-secret',
			TRIAGE_PROPOSAL_SECRET: 'e2e-proposal-secret-not-a-secret-000',
			OPENROUTER_BASE_URL: `http://127.0.0.1:${openRouterStubPort}/api/v1`,
		},
		url: `${apiUrl}/health`,
		reuseExistingServer: !process.env.CI,
		timeout: 60_000,
	},
	web,
];

const mediaServers: NonNullable<PlaywrightTestConfig['webServer']> = [
	{
		// The gateway verifies the clinician's access token against the same pool as the api.
		command: 'node --env-file=../../.env.local --import ./dist/lifecycle.js --import ./dist/telemetry.js dist/main.js',
		cwd: '../media-gateway',
		// Four tiles plus hover preloads, three browsers and the latency loops all connect from one address: the
		// default of 120 upgrades a minute would answer 429 and the numbers would measure the limiter.
		env: { MEDIA_UPGRADES_PER_MINUTE: '5000' },
		url: 'http://127.0.0.1:8090/health',
		reuseExistingServer: false,
		timeout: 60_000,
	},
	{
		// ffmpeg runs from the pinned container image; the first run pulls it. The producer is ready once it connected.
		command: 'node dist/main.js',
		cwd: '../stream-sim',
		// Four Beds, each published at 360p and 720p (the default Renditions): eight ffmpeg containers.
		env: { STREAM_IDS: 'bed-1,bed-2,bed-3,bed-4' },
		wait: { stdout: /connected to the gateway/ },
		reuseExistingServer: false,
		timeout: 180_000,
		gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
	},
	web,
];

export default defineConfig({
	testDir: './tests',
	workers: 1,
	// The hosted-login round trip against the Vite dev server failed twice in WebKit ("Sign-in failed" on the
	// callback) during development and has not reproduced since (96 WebKit sign-ins with full traces, no failure), so
	// its cause is open (gap G-14). One retry in CI keeps that from failing a run that proves something else, and the
	// github reporter annotates every retried (flaky) test so a retry is never silent.
	retries: process.env.CI ? 1 : 0,
	forbidOnly: Boolean(process.env.CI),
	reporter: process.env.CI ? [['list'], ['github'], ['html', { open: 'never' }]] : 'list',
	outputDir: 'test-results',
	// A trace records every response body, including the token endpoint's, and the HTML report is uploaded from CI, so
	// CI keeps no trace. A failed test keeps a video and a screenshot, which carry no network bodies; traces stay
	// local, where they are not uploaded.
	use: {
		baseURL: webOrigin,
		trace: process.env.CI ? 'off' : 'retain-on-failure',
		video: 'retain-on-failure',
		screenshot: 'only-on-failure',
	},
	projects: remote
		? [{ name: 'cognito-remote', use: { ...devices['Desktop Chrome'] }, testMatch: /scopes|mfa|ws-idle/ }]
		: media
			? [
					{ name: 'media-chromium', use: { ...devices['Desktop Chrome'] }, testMatch: /live-tile|focus-grid/ },
					{ name: 'media-firefox', use: { ...devices['Desktop Firefox'] }, testMatch: /live-tile|focus-grid/ },
					{ name: 'media-webkit', use: { ...devices['Desktop Safari'] }, testMatch: /live-tile|focus-grid/ },
				]
			: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] }, testIgnore: /live-tile|focus-grid/ }],
	// A remote run drives the deployed stack: nothing starts locally.
	webServer: remote ? [] : media ? mediaServers : apiServers,
});
