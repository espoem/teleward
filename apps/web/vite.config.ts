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
	// The browser calls the api on its own origin (no CORS); in production the load balancer routes /graphql to the
	// api, and the dev server does the same here (docs/adr/0007).
	server: {
		port,
		strictPort: true,
		proxy: { '/graphql': process.env['API_PROXY_TARGET'] ?? 'http://localhost:3000' },
	},
});
