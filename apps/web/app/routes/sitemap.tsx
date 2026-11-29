import { directoryEnv } from '~/directory/env.server';
import { buildSitemapRoot } from '~/directory/sitemap.server';
import { apiSitemapSource } from '~/directory/sitemap-source.server';

export async function loader() {
	const xml = await buildSitemapRoot({ baseUrl: directoryEnv.baseUrl, source: apiSitemapSource });
	return new Response(xml, {
		headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
	});
}
