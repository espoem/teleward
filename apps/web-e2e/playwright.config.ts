import { randomBytes } from 'node:crypto';
import { defineConfig, devices, type PlaywrightTestConfig } from '@playwright/test';
import { apiUrl, loadEnv, remote } from './support/env.ts';

// Loads `.env.local` into process.env, which the web servers below inherit.
loadEnv();

// `nx run web-e2e:e2e-media` sets E2E_MEDIA=1: the live-tile spec runs in all three engines against the real media
// path (stream-sim with ffmpeg in a container, media-gateway, web), without the api and PostgreSQL.
const media = process.env.E2E_MEDIA === '1';
// `nx run web-e2e:e2e-webcam` sets E2E_WEBCAM=1: the patient shares a fake camera (all three engines watch it; WebKit
// cannot capture, see tests/webcam.spec.ts). It needs the api and PostgreSQL, because the gateway asks the api who may
// upload and watch, and no stream-sim.
const webcam = process.env.E2E_WEBCAM === '1';
// The producer secret is new on every run and never leaves the two processes that need it.
process.env.MEDIA_INGEST_TOKEN ??= randomBytes(24).toString('hex');
// The AI triage assistant talks to a recorded OpenRouter stub, never to the real service (ADR 0014). The key below is
// a placeholder the stub ignores; the api's own OPENROUTER_API_KEY from the shell is replaced, so a real key never
// reaches a test.
const openRouterStubPort = process.env.E2E_OPENROUTER_STUB_PORT ?? '4610';
// Another worktree may hold 8090: E2E_GATEWAY_PORT moves the gateway and the address the web app opens.
const gatewayPort = process.env.E2E_GATEWAY_PORT ?? '8090';
const mediaGatewayUrl = `ws://127.0.0.1:${gatewayPort}`;
// Another worktree may hold 5173: WEB_PORT moves the web server (bootstrap the identity with the matching WEB_ORIGIN).
const webPort = process.env.WEB_PORT ?? '5173';
const webOrigin = `http://localhost:${webPort}`;
// Optional browser filter for CI matrix jobs (`chromium` | `firefox` | `webkit`). Unset runs all projects.
const browserFilter = process.env.E2E_BROWSER;

const web = {
	// Production build + react-router-serve: avoids cold Vite dev-server dependency re-optimization reloads
	// that consume the one-time OAuth authorization code on the first navigation (#38).
	command: 'pnpm exec react-router build && pnpm exec react-router-serve build/server/index.js',
	cwd: '../web',
	url: webOrigin,
	reuseExistingServer: !process.env.CI,
	timeout: 120_000,
	// The web server forwards the api paths to the api (routes/api-proxy.tsx), and its server-side rendering reads the
	// Directory from it.
	env: {
		NODE_ENV: 'production',
		PORT: webPort,
		PUBLIC_BASE_URL: webOrigin,
		VITE_MEDIA_GATEWAY_URL: mediaGatewayUrl,
		DIRECTORY_API_URL: apiUrl,
	},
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
		command:
			'node --env-file=../../.env.local --import @teleward/runtime/lifecycle --import ./dist/telemetry.js dist/main.js',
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
		command:
			'node --env-file=../../.env.local --import @teleward/runtime/lifecycle --import ./dist/telemetry.js dist/main.js',
		cwd: '../media-gateway',
		// Four tiles plus hover preloads, three browsers and the latency loops all connect from one address: the
		// default of 120 upgrades a minute would answer 429 and the numbers would measure the limiter.
		env: { MEDIA_UPGRADES_PER_MINUTE: '5000', PORT: gatewayPort },
		url: `http://127.0.0.1:${gatewayPort}/health`,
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

const webcamServers: NonNullable<PlaywrightTestConfig['webServer']> = [
	apiServers[1]!,
	{
		command:
			'node --env-file=../../.env.local --import @teleward/runtime/lifecycle --import ./dist/telemetry.js dist/main.js',
		cwd: '../media-gateway',
		env: {
			PORT: gatewayPort,
			// The gateway asks the api who may upload and watch; ffmpeg runs from the pinned image (CONTAINER_ENGINE).
			MEDIA_API_URL: apiUrl,
			// Three engines, a clinician and a patient from one address; and a finished consultation closes within a second.
			MEDIA_UPGRADES_PER_MINUTE: '5000',
			MEDIA_CONSULTATION_CHECK_MS: '1000',
		},
		url: `http://127.0.0.1:${gatewayPort}/health`,
		reuseExistingServer: false,
		timeout: 60_000,
		gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
	},
	web,
];

// A fake camera, with no permission prompt: the browser's own switches, not a stub in the page.
const chromiumFakeCamera = {
	...devices['Desktop Chrome'],
	launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
};
const firefoxFakeCamera = {
	...devices['Desktop Firefox'],
	launchOptions: {
		firefoxUserPrefs: { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true },
	},
};

export default defineConfig({
	testDir: './tests',
	workers: 1,
	retries: 0,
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
	projects: (remote
		? [{ name: 'cognito-remote', use: { ...devices['Desktop Chrome'] }, testMatch: /scopes|mfa|ws-idle/ }]
		: webcam
			? [
					{ name: 'webcam-chromium', use: chromiumFakeCamera, testMatch: /webcam/ },
					{ name: 'webcam-firefox', use: firefoxFakeCamera, testMatch: /webcam/ },
					// WebKit watches; the patient captures in Chromium (WebKit has no fake camera).
					{ name: 'webcam-webkit', use: { ...devices['Desktop Safari'] }, testMatch: /webcam/ },
				]
			: media
				? [
						{ name: 'media-chromium', use: { ...devices['Desktop Chrome'] }, testMatch: /live-tile|focus-grid/ },
						{ name: 'media-firefox', use: { ...devices['Desktop Firefox'] }, testMatch: /live-tile|focus-grid/ },
						{ name: 'media-webkit', use: { ...devices['Desktop Safari'] }, testMatch: /live-tile|focus-grid/ },
					]
				: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] }, testIgnore: /live-tile|focus-grid|webcam/ }]
	).filter((project) => !browserFilter || project.name.endsWith(browserFilter)),
	// A remote run drives the deployed stack: nothing starts locally.
	webServer: remote ? [] : webcam ? webcamServers : media ? mediaServers : apiServers,
});
