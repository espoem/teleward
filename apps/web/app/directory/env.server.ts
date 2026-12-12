import * as z from 'zod/mini';

const origin = z.pipe(
	z.url({ protocol: /^https?$/ }),
	z.transform((value) => new URL(value).origin),
);

/**
 * The two addresses the directory needs: where the public site lives (canonical, hreflang, sitemap) and
 * where the api answers. Production has no default api, so a missing value stops the server at start-up.
 * Production may leave `PUBLIC_BASE_URL` unset; `publicOrigin` then takes the origin from each request.
 */
export function parseDirectoryEnv(env: Record<string, string | undefined>) {
	const production = env.NODE_ENV === 'production';
	const schema = z.object({
		PUBLIC_BASE_URL: production ? z.optional(origin) : z.prefault(origin, 'http://localhost:5173'),
		DIRECTORY_API_URL: production ? origin : z.prefault(origin, 'http://localhost:3000'),
	});
	const parsed = z.parse(schema, env);
	return { baseUrl: parsed.PUBLIC_BASE_URL, apiUrl: parsed.DIRECTORY_API_URL };
}

// Evaluated once when the server loads the module, so a bad production environment fails fast.
export const directoryEnv = parseDirectoryEnv(process.env);

/**
 * Where the public site lives, for canonical, hreflang and sitemap URLs: `PUBLIC_BASE_URL` when set, otherwise
 * `https://` and the request's `Host`. On AWS the web's origin exists only after its service does, and setting it
 * afterwards would deploy the service again on an endpoint that scanners already probe (ADR 0016). There the Express
 * load balancer forwards a request to the web only when `Host` is the web's own endpoint, and TLS ends at the load
 * balancer. `X-Forwarded-Host` is never read, because any client can set it.
 */
export function publicOrigin(request: Request, { baseUrl }: { baseUrl: string | undefined } = directoryEnv): string {
	if (baseUrl) return baseUrl;
	const url = URL.parse(`https://${request.headers.get('host') ?? ''}`);
	if (!url?.hostname || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
		throw new Response('Bad Request', { status: 400 });
	return url.origin;
}
