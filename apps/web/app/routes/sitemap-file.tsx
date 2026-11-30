import type { Route } from './+types/sitemap-file';
import { directoryEnv } from '~/directory/env.server';
import { buildSitemapFile, sitemapNotFound } from '~/directory/sitemap.server';
import { apiSitemapSource } from '~/directory/sitemap-source.server';

export async function loader({ params }: Route.LoaderArgs) {
	const page = /^[0-9]{1,6}$/.test(params.page) ? Number(params.page) : 0;
	if (sitemapNotFound(page, await apiSitemapSource.total())) throw new Response(null, { status: 404 });
	const xml = await buildSitemapFile({ baseUrl: directoryEnv.baseUrl, source: apiSitemapSource }, page);
	return new Response(xml, {
		headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
	});
}
