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
		testTimeout: 60000,
		hookTimeout: 60000,
		reporters: ['default'],
	},
}));
