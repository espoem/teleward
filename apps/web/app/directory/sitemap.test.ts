import { describe, expect, it } from 'vitest';
import {
	buildSitemapFile,
	buildSitemapRoot,
	providersPerFile,
	sitemapNotFound,
	type SitemapSource,
} from './sitemap.server';

function sourceOf(count: number, pageSize = 2): SitemapSource & { calls: number } {
	const ids = Array.from({ length: count }, (_, index) => ({
		id: `id-${String(index).padStart(3, '0')}`,
		updatedAt: '2026-11-01T10:00:00.000Z',
	}));
	const state = { calls: 0 };
	return {
		get calls() {
			return state.calls;
		},
		total: async () => count,
		ids: async (after) => {
			state.calls += 1;
			const start = after ? Number(after) : 0;
			const items = ids.slice(start, start + pageSize);
			return { items, nextCursor: start + pageSize < count ? String(start + pageSize) : null };
		},
	};
}
const base = 'https://teleward.test';
const locs = (xml: string) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1] ?? '');

describe('sitemap', () => {
	it('lists every provider in every locale with hreflang alternates when it fits in one file', async () => {
		const xml = await buildSitemapRoot({ baseUrl: base, source: sourceOf(3) });
		expect(xml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
		expect(locs(xml)).toEqual([
			`${base}/en/directory`,
			`${base}/cs/directory`,
			...['000', '001', '002'].flatMap((n) => [`${base}/en/directory/id-${n}`, `${base}/cs/directory/id-${n}`]),
		]);
		expect(xml).toContain(`<xhtml:link rel="alternate" hreflang="cs" href="${base}/cs/directory/id-000"/>`);
		expect(xml).toContain(`<xhtml:link rel="alternate" hreflang="en" href="${base}/en/directory/id-000"/>`);
		expect(xml).toContain(`<xhtml:link rel="alternate" hreflang="x-default" href="${base}/en/directory/id-000"/>`);
		expect(xml).toContain('<lastmod>2026-11-01T10:00:00.000Z</lastmod>');
	});

	it('walks every page of the id source, not only the first 50', async () => {
		const xml = await buildSitemapRoot({ baseUrl: base, source: sourceOf(120, 50) });
		expect(locs(xml)).toHaveLength(2 + 120 * 2);
	});

	it('answers with a sitemap index once the files would exceed the URL limit', async () => {
		const source = sourceOf(5);
		const options = { baseUrl: base, source, maxUrlsPerFile: 6 };
		expect(providersPerFile(6)).toBe(2);
		const index = await buildSitemapRoot(options);
		expect(index).toContain('<sitemapindex');
		expect(locs(index)).toEqual([`${base}/sitemap/1`, `${base}/sitemap/2`, `${base}/sitemap/3`]);
	});

	it('splits the providers over the files without gaps or duplicates and under the limit', async () => {
		const source = sourceOf(5);
		const options = { baseUrl: base, source, maxUrlsPerFile: 6 };
		const files = await Promise.all([1, 2, 3].map((page) => buildSitemapFile(options, page)));
		for (const file of files) expect(locs(file).length).toBeLessThanOrEqual(6);
		const providerUrls = files.flatMap(locs).filter((url) => /id-\d+$/.test(url));
		expect(providerUrls).toHaveLength(10);
		expect(new Set(providerUrls).size).toBe(10);
		expect(locs(files[0] ?? '')).toContain(`${base}/en/directory`);
		expect(locs(files[1] ?? '')).not.toContain(`${base}/en/directory`);
	});

	it('knows which page numbers exist', () => {
		expect(sitemapNotFound(1, 5, 6)).toBe(false);
		expect(sitemapNotFound(3, 5, 6)).toBe(false);
		expect(sitemapNotFound(4, 5, 6)).toBe(true);
		expect(sitemapNotFound(0, 5, 6)).toBe(true);
		expect(sitemapNotFound(1, 0)).toBe(false);
	});

	it('escapes markup in a url instead of writing it raw', async () => {
		const source: SitemapSource = {
			total: async () => 1,
			ids: async () => ({ items: [{ id: 'a<b>&c', updatedAt: '2026-11-01T10:00:00.000Z' }], nextCursor: null }),
		};
		const xml = await buildSitemapRoot({ baseUrl: base, source });
		expect(xml).not.toContain('a<b>');
		expect(xml).toContain('a%3Cb%3E%26c');
	});
});
