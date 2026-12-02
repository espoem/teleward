import { defineConfig } from 'vitest/config';

export default defineConfig(() => ({
	root: import.meta.dirname,
	// graphql 17 ships a CommonJS and an ESM build. Node picks the ESM one for graphql-yoga; Vite would pick the
	// CommonJS one for our imports (condition `node`), and two copies of graphql break instanceof checks.
	ssr: { resolve: { conditions: ['module-sync'] } },
	cacheDir: '../../node_modules/.vite/apps/api-integration',
	test: {
		name: 'api-integration',
		watch: false,
		globals: true,
		environment: 'node',
		include: ['test-integration/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
		// One shared PostgreSQL container for the run (a database per suite); see support/postgres-global-setup.ts.
		globalSetup: ['./test-integration/support/postgres-global-setup.ts'],
		testTimeout: 60000,
		// A suite's hooks start the api, run migrations and, in two suites, an own container: a cold image pull on CI fits.
		hookTimeout: 180000,
		reporters: ['default'],
	},
}));
