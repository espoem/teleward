import { directoryEnv } from '~/directory/env.server';

export function loader() {
	// The Sitemap line must be an absolute URL, so it is built from the public base URL.
	const body = `User-agent: *\nAllow: /\n\nSitemap: ${directoryEnv.baseUrl}/sitemap.xml\n`;
	return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
