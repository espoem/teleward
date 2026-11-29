import { reactRouter } from '@react-router/dev/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	// The generated `.env.local` at the repository root holds the VITE_COGNITO_* settings.
	envDir: '../..',
	plugins: [reactRouter()],
	resolve: { tsconfigPaths: true },
	// The browser calls the api on its own origin (no CORS); in production the load balancer routes /graphql to the
	// api, and the dev server does the same here (docs/adr/0007).
	server: {
		port: 5173,
		strictPort: true,
		proxy: { '/graphql': process.env['API_PROXY_TARGET'] ?? 'http://localhost:3000' },
	},
});
