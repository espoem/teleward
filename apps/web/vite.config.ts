import { reactRouter } from '@react-router/dev/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	// The generated `.env.local` at the repository root holds the VITE_COGNITO_* settings.
	envDir: '../..',
	plugins: [reactRouter()],
	resolve: { tsconfigPaths: true },
	// With server rendering, the dev server finds these browser-only dependencies when the first page loads, then
	// re-optimizes and drops that page's module requests (504 Outdated Optimize Dep), so a cold first load never
	// hydrates. Listing them up front makes the first optimization complete.
	optimizeDeps: {
		include: [
			'@reduxjs/toolkit',
			'cockatiel',
			'oauth4webapi',
			'react-redux',
			'redux-saga',
			'redux-saga/effects',
			'zod/mini',
		],
	},
	// The browser calls the api on its own origin (no CORS); in production the load balancer routes /graphql to the
	// api, and the dev server does the same here (docs/adr/0007).
	server: {
		port: 5173,
		strictPort: true,
		proxy: {
			'/graphql': process.env['API_PROXY_TARGET'] ?? 'http://localhost:3000',
			// The ward event stream (SSE).
			'/stations': process.env['API_PROXY_TARGET'] ?? 'http://localhost:3000',
			// Booking, the WaitingRoom and the FHIR Appointment search (ticket 15).
			'/appointments': process.env['API_PROXY_TARGET'] ?? 'http://localhost:3000',
			'/fhir': process.env['API_PROXY_TARGET'] ?? 'http://localhost:3000',
		},
	},
});
