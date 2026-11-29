import { reactRouter } from '@react-router/dev/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	// The generated `.env.local` at the repository root holds the VITE_COGNITO_* settings.
	envDir: '../..',
	plugins: [reactRouter()],
	resolve: { tsconfigPaths: true },
	server: { port: 5173, strictPort: true },
});
