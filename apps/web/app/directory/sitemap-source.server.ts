import { fetchProviders, fetchSitemapIds } from './api.server';
import type { SitemapSource } from './sitemap.server';

/** The sitemap reads provider ids from the api: a count for the file layout, then id pages in (name, id) order. */
export const apiSitemapSource: SitemapSource = {
	total: async () => (await fetchProviders({ limit: 1 })).total,
	ids: (after) => fetchSitemapIds(after),
};
