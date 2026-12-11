import { reactRouter } from '@react-router/dev/vite';
import { defineConfig } from 'vite';
import * as z from 'zod/mini';

// The dev server port. 5173 is the registered callback origin; a second worktree sets WEB_PORT and bootstraps the
// identity with WEB_ORIGIN=http://localhost:<port> (docs/runbooks/local.md).
const WebPort = z.prefault(z.coerce.number().check(z.int(), z.minimum(1024), z.maximum(65_535)), 5173);
const port = z.parse(WebPort, process.env['WEB_PORT']);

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
	server: {
		port,
		strictPort: true,
		// The api proxy (routes/api-proxy.tsx) sees browsers leave: a navigation closes the SSE stream. React Router's dev
		// handler reports each aborted request as a server error, and the overlay then covers every open page and takes
		// its clicks (the e2e run of #49). The production server ignores an aborted request; errors stay in the terminal.
		hmr: { overlay: false },
	},
});
