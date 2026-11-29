import { defineConfig } from 'vitest/config';

export default defineConfig(() => ({
	root: import.meta.dirname,
	cacheDir: '../../node_modules/.vite/apps/media-gateway-integration',
	test: {
		name: 'media-gateway-integration',
		watch: false,
		globals: true,
		environment: 'node',
		include: ['test-integration/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
		testTimeout: 60000,
		hookTimeout: 60000,
		reporters: ['default'],
	},
}));
