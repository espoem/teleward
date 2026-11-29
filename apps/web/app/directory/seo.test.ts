import { describe, expect, it } from 'vitest';
import { practice, provider, XSS_NAME } from './fixtures';
import {
	isPractitionerPractice,
	listJsonLd,
	noIndexMeta,
	pageMeta,
	parseLocale,
	providerJsonLd,
	serializeJsonLd,
} from './seo';

describe('serializeJsonLd', () => {
	it.each(['<', '>', '&', '\u2028', '\u2029'])('escapes %j so it cannot appear raw in the HTML', (character) => {
		const out = serializeJsonLd({ name: `a${character}b` });
		expect(out).not.toContain(character);
		expect(JSON.parse(out)).toEqual({ name: `a${character}b` });
	});

	it('keeps a </script> payload inside one JSON string', () => {
		const out = serializeJsonLd({ name: XSS_NAME });
		expect(out).not.toContain('</script');
		expect(out).toContain('\\u003c/script\\u003e');
		expect(JSON.parse(out).name).toBe(XSS_NAME);
	});
});

describe('pageMeta', () => {
	const meta = pageMeta({ baseUrl: 'https://teleward.test', locale: 'cs', id: 'abc', title: 'T', description: 'D' });
	const links = meta.filter((entry) => 'tagName' in entry);

	it('has a canonical for its own locale and one hreflang per locale plus x-default', () => {
		expect(links).toContainEqual({ tagName: 'link', rel: 'canonical', href: 'https://teleward.test/cs/directory/abc' });
		const alternates = Object.fromEntries(
			links.filter((entry) => entry.rel === 'alternate').map((entry) => [entry.hrefLang, entry.href]),
		);
		expect(alternates).toEqual({
			cs: 'https://teleward.test/cs/directory/abc',
			en: 'https://teleward.test/en/directory/abc',
			'x-default': 'https://teleward.test/en/directory/abc',
		});
	});

	it('has a canonical for the list page without an id', () => {
		const list = pageMeta({ baseUrl: 'https://teleward.test', locale: 'en', title: 'T', description: 'D' });
		expect(list).toContainEqual({ tagName: 'link', rel: 'canonical', href: 'https://teleward.test/en/directory' });
	});
});

describe('noIndexMeta', () => {
	it('has no canonical or alternates and asks not to be indexed', () => {
		const meta = noIndexMeta('en', 'Provider not found');
		expect(meta.some((entry) => 'tagName' in entry)).toBe(false);
		expect(meta).toContainEqual({ name: 'robots', content: 'noindex' });
	});
});

describe('parseLocale', () => {
	it.each([
		['cs', 'cs'],
		['en', 'en'],
		['fr', null],
		['CS', null],
		['', null],
		[undefined, null],
	])('%j -> %j', (value, expected) => {
		expect(parseLocale(value)).toBe(expected);
	});
});

describe('structured data', () => {
	const url = 'https://teleward.test/en/directory/x';

	it('describes a hospital as a MedicalClinic only', () => {
		const types = (providerJsonLd(provider, url)['@graph'] as { '@type': string }[]).map((node) => node['@type']);
		expect(types).toEqual(['MedicalClinic']);
	});

	it('describes a practitioner practice as a MedicalClinic and a Physician', () => {
		const graph = providerJsonLd(practice, url)['@graph'] as { '@type': string; name: string }[];
		expect(graph.map((node) => node['@type'])).toEqual(['MedicalClinic', 'Physician']);
		expect(graph.every((node) => node.name === practice.name)).toBe(true);
	});

	it.each([
		['Samostatná ordinace lékaře specialisty', true],
		['Samostatná ordinace zubního lékaře', true],
		['Fakultní nemocnice', false],
		['Lékárna', false],
	])('treats %j as a practitioner practice: %s', (type, expected) => {
		expect(isPractitionerPractice(type)).toBe(expected);
	});

	it('maps address, phone, website and coordinates', () => {
		const [clinic] = providerJsonLd(provider, url)['@graph'] as unknown as Record<string, unknown>[];
		expect(clinic).toMatchObject({
			telephone: '+420 224 431 111',
			sameAs: 'https://www.fnmotol.cz/',
			address: { '@type': 'PostalAddress', postalCode: '15006', streetAddress: 'V Úvalu 84' },
			geo: { latitude: 50.0755 },
		});
	});

	it('lists the providers of a page in order', () => {
		const list = listJsonLd([
			{ name: 'A', url: 'u1' },
			{ name: 'B', url: 'u2' },
		]);
		expect(list.itemListElement).toMatchObject([
			{ position: 1, name: 'A' },
			{ position: 2, name: 'B' },
		]);
	});
});
