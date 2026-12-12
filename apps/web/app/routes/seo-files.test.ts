import { afterEach, describe, expect, it, vi } from 'vitest';
import { loader as robots } from './robots';
import { loader as sitemap } from './sitemap';
import { loader as sitemapFile } from './sitemap-file';

afterEach(() => vi.unstubAllGlobals());

const request = new Request('http://localhost:5173/');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

describe('robots.txt', () => {
	it('points at the sitemap with an absolute URL', async () => {
		const response = robots({ request });
		expect(response.headers.get('content-type')).toContain('text/plain');
		const body = await response.text();
		expect(body).toMatch(/^Sitemap: https?:\/\/[^/\s]+\/sitemap\.xml$/m);
		expect(body).toContain('User-agent: *');
	});
});

describe('sitemap routes over the api', () => {
	const ids = {
		items: [{ id: '11111111-1111-4111-8111-111111111111', updatedAt: '2026-11-01T10:00:00.000Z' }],
		nextCursor: null,
	};
	const stubApi = (total: number) =>
		vi.stubGlobal('fetch', async (url: URL) =>
			String(url).includes('/directory/sitemap') ? json(ids) : json({ items: [], total, nextCursor: null }),
		);

	it('serves the urlset with hreflang alternates', async () => {
		stubApi(1);
		const response = await sitemap({ request });
		expect(response.headers.get('content-type')).toContain('application/xml');
		const xml = await response.text();
		expect(xml).toContain('<urlset');
		expect(xml).toContain('hreflang="cs"');
		expect(xml).toContain('/cs/directory/11111111-1111-4111-8111-111111111111');
	});

	it('serves file 1 and refuses a page that does not exist', async () => {
		stubApi(1);
		expect(await (await sitemapFile({ request, params: { page: '1' } } as never)).text()).toContain('<urlset');
		for (const page of ['0', '2', 'abc', '1e3', '-1']) {
			await expect(sitemapFile({ request, params: { page } } as never)).rejects.toMatchObject({ status: 404 });
		}
	});
});
