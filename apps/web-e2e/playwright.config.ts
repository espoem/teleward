import { defineConfig, devices } from '@playwright/test';
import { loadEnv } from './support/env.ts';

// Loads `.env.local` into process.env, which the web servers below inherit.
loadEnv();

export default defineConfig({
	testDir: './tests',
	workers: 1,
	forbidOnly: Boolean(process.env.CI),
	reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
	outputDir: 'test-results',
	// Traces record token endpoint responses, so CI keeps none; the artifact is the HTML report only.
	use: { baseURL: 'http://localhost:5173', trace: process.env.CI ? 'off' : 'retain-on-failure' },
	projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
	webServer: [
		{
			// `nx run web-e2e:e2e` builds the api first.
			// --env-file gives the api the COGNITO_* settings the bootstrap wrote, the same way locally and in CI.
			command: 'node --env-file=../../.env.local --import ./dist/telemetry.js dist/main.js',
			cwd: '../api',
			// AUTO_MIGRATE applies the migrations on start, the way a deployment does, so the first request finds its tables.
			env: { ...(process.env as Record<string, string>), AUTO_MIGRATE: 'true' },
			url: 'http://localhost:3000/health',
			reuseExistingServer: !process.env.CI,
			timeout: 60_000,
		},
		{
			command: 'pnpm exec react-router dev',
			cwd: '../web',
			url: 'http://localhost:5173',
			reuseExistingServer: !process.env.CI,
			timeout: 120_000,
		},
	],
});
