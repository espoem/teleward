import { expect, test } from '@playwright/test';
import { Client } from 'pg';

// Directory SEO seam (spec.md, Testing Decisions): the server-rendered HTML a crawler receives, read through
// the running web app and api over real HTTP. Rows are seeded straight into the read model.
const DATABASE_URL = process.env.DATABASE_URL;
const BASE = 'http://localhost:5173';
const XSS = 'Clinic </script><script>window.pwned=1</script>';

interface Seed {
	key: string;
	name: string;
	type: string;
}
const SEEDS: Seed[] = [
	{ key: 'nrpzs:00064203:9000000001', name: 'Hospital Seo Test', type: 'Fakultní nemocnice' },
	{
		key: 'nrpzs:00064203:9000000002',
		name: 'Practice Seo Test',
		type: 'Samostatná ordinace praktického lékaře pro dospělé',
	},
	{ key: 'nrpzs:00064203:9000000003', name: XSS, type: 'Fakultní nemocnice' },
];
const ids = new Map<string, string>();

test.beforeAll(async () => {
	if (!DATABASE_URL) throw new Error('DATABASE_URL must point at the database the api uses');
	const client = new Client({ connectionString: DATABASE_URL });
	await client.connect();
	try {
		await client.query(`DELETE FROM directory_providers WHERE natural_key LIKE 'nrpzs:00064203:900000000%'`);
		for (const [index, seed] of SEEDS.entries()) {
			const { rows } = await client.query(
				`INSERT INTO directory_providers
				 (natural_key, version, event_id, event_time, content_hash, ico, place_of_care_id, name, provider_type,
				  specialties, address, contacts, attribution)
				 VALUES ($1, 1, $2, now(), $3, '00064203', $4, $5, $6, ARRAY['pediatrie'],
				  '{"region":"Praha","district":"Praha","municipality":"Praha","postal_code":"15006","country_code":"CZ"}',
				  '{"phone":"+420 111 222 333"}',
				  '{"source_name":"NRPZS (ÚZIS ČR)","licence":"CC BY 4.0","retrieved_at":"2026-11-28T12:10:00+01:00"}')
				 RETURNING id`,
				[seed.key, `seo-${index}`, `sha256:${String(index).repeat(64)}`, `900000000${index + 1}`, seed.name, seed.type],
			);
			ids.set(seed.name, rows[0].id);
		}
	} finally {
		await client.end();
	}
});

const jsonLdBlocks = (html: string) =>
	[...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((match) =>
		JSON.parse(match[1] ?? ''),
	);

test('a detail page carries JSON-LD, canonical, hreflang and the right language', async ({ request }) => {
	const id = ids.get('Hospital Seo Test');
	const response = await request.get(`${BASE}/cs/directory/${id}`);
	expect(response.status()).toBe(200);
	const html = await response.text();
	expect(html).toContain('<html lang="cs"');
	expect(html).toContain(`<link rel="canonical" href="${BASE}/cs/directory/${id}"/>`);
	for (const [lang, locale] of [
		['cs', 'cs'],
		['en', 'en'],
		['x-default', 'en'],
	] as const) {
		// React writes the attribute as hrefLang; HTML attribute names are case-insensitive.
		expect(html.toLowerCase()).toContain(`hreflang="${lang}" href="${BASE}/${locale}/directory/${id}"`.toLowerCase());
	}
	const [ld, ...rest] = jsonLdBlocks(html);
	expect(rest).toHaveLength(0);
	expect(ld['@graph'].map((node: { '@type': string }) => node['@type'])).toEqual(['MedicalClinic']);
	expect(html).toContain('CC BY 4.0');
});

test('a practitioner practice also emits a Physician', async ({ request }) => {
	const html = await (await request.get(`${BASE}/en/directory/${ids.get('Practice Seo Test')}`)).text();
	expect(html).toContain('<html lang="en"');
	const [ld] = jsonLdBlocks(html);
	expect(ld['@graph'].map((node: { '@type': string }) => node['@type'])).toEqual(['MedicalClinic', 'Physician']);
});

test('a name that tries to close the script tag stays one JSON-LD block', async ({ request }) => {
	const html = await (await request.get(`${BASE}/en/directory/${ids.get(XSS)}`)).text();
	expect(jsonLdBlocks(html)).toHaveLength(1);
	expect(html).not.toContain('<script>window.pwned');
});

test('a missing provider is a real 404 without a canonical', async ({ request }) => {
	const response = await request.get(`${BASE}/en/directory/00000000-0000-4000-8000-000000000000`);
	expect(response.status()).toBe(404);
	const html = await response.text();
	expect(html).not.toContain('rel="canonical"');
	expect(html).toContain('noindex');
});

test('the list page is canonical per language and links to providers', async ({ request }) => {
	const html = await (await request.get(`${BASE}/en/directory?q=Seo`)).text();
	expect(html).toContain(`<link rel="canonical" href="${BASE}/en/directory"/>`);
	expect(html).toContain(`/en/directory/${ids.get('Hospital Seo Test')}`);
	expect(jsonLdBlocks(html)[0]['@type']).toBe('ItemList');
});

test('robots.txt names an absolute sitemap and the sitemap lists hreflang alternates', async ({ request }) => {
	const robots = await (await request.get(`${BASE}/robots.txt`)).text();
	expect(robots).toContain(`Sitemap: ${BASE}/sitemap.xml`);
	const sitemap = await (await request.get(`${BASE}/sitemap.xml`)).text();
	expect(sitemap).toContain(`<loc>${BASE}/en/directory/${ids.get('Hospital Seo Test')}</loc>`);
	expect(sitemap).toContain('hreflang="cs"');
});

test('the page renders for a visitor with attribution visible', async ({ page }) => {
	await page.goto(`${BASE}/cs/directory`);
	await expect(page.getByText('CC BY 4.0')).toBeVisible();
	await expect(page.getByRole('heading', { level: 1 })).toContainText('Veřejný adresář');
});
