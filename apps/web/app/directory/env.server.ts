import * as z from 'zod/mini';

const origin = z.pipe(
	z.url({ protocol: /^https?$/ }),
	z.transform((value) => new URL(value).origin),
);

/**
 * The two addresses the directory needs: where the public site lives (canonical, hreflang, sitemap) and
 * where the api answers. Production has no defaults, so a missing value stops the server at start-up
 * instead of publishing canonical URLs on a placeholder host.
 */
export function parseDirectoryEnv(env: Record<string, string | undefined>) {
	const production = env.NODE_ENV === 'production';
	const schema = z.object({
		PUBLIC_BASE_URL: production ? origin : z.prefault(origin, 'http://localhost:5173'),
		DIRECTORY_API_URL: production ? origin : z.prefault(origin, 'http://localhost:3000'),
	});
	const parsed = z.parse(schema, env);
	return { baseUrl: parsed.PUBLIC_BASE_URL, apiUrl: parsed.DIRECTORY_API_URL };
}

// Evaluated once when the server loads the module, so a bad production environment fails fast.
export const directoryEnv = parseDirectoryEnv(process.env);
