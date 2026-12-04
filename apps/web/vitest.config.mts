import { defineConfig } from 'vitest/config';

// No React Router plugin: tests import route modules and components directly, never the dev server.
export default defineConfig({
	root: import.meta.dirname,
	cacheDir: '../../node_modules/.vite/apps/web',
	resolve: { tsconfigPaths: true },
	test: {
		name: 'web',
		watch: false,
		environment: 'jsdom',
		include: ['app/**/*.test.{ts,tsx}'],
		reporters: ['default'],
		env: {
			// Real-user monitoring is off in tests: no page load starts it, whatever renders the root.
			VITE_RUM_SAMPLE_RATE: '0',
			VITE_COGNITO_ISSUER: 'http://localhost:4566/test-pool',
			VITE_COGNITO_CLIENT_ID: 'test-client',
			VITE_COGNITO_AUTHORIZATION_ENDPOINT: 'http://localhost:4566/oauth2/authorize',
			VITE_COGNITO_TOKEN_ENDPOINT: 'http://localhost:4566/oauth2/token',
			VITE_COGNITO_LOGOUT_ENDPOINT: 'http://localhost:4566/logout',
		},
		coverage: { reportsDirectory: './test-output/vitest/coverage', provider: 'v8' as const },
	},
});
