import type { MetaDescriptor } from 'react-router';
import type { Graph, ItemList, MedicalClinic, Physician, PostalAddress, WithContext } from 'schema-dts';
import { LOCALES, messages, type Locale } from '~/i18n';
import type { DirectoryProvider } from './types';

/** The locale named by the route's `:lang` segment, or null for anything else. */
export function parseLocale(value: string | undefined): Locale | null {
	return LOCALES.find((locale) => locale === value) ?? null;
}

export function directoryPath(locale: Locale, id?: string): string {
	return id === undefined ? `/${locale}/directory` : `/${locale}/directory/${encodeURIComponent(id)}`;
}

/**
 * Canonical and hreflang links for one page, built from the public base URL the loader returns. The same
 * helper serves the list and the detail page, so both agree on the host and the alternates.
 */
export function pageMeta(options: {
	baseUrl: string;
	locale: Locale;
	id?: string;
	title: string;
	description: string;
}) {
	const { baseUrl, locale, id, title, description } = options;
	const url = (target: Locale) => `${baseUrl}${directoryPath(target, id)}`;
	return [
		{ title },
		{ name: 'description', content: description },
		{ tagName: 'link', rel: 'canonical', href: url(locale) },
		...LOCALES.map((target) => ({ tagName: 'link', rel: 'alternate', hrefLang: target, href: url(target) })),
		{ tagName: 'link', rel: 'alternate', hrefLang: 'x-default', href: url('en') },
	] satisfies MetaDescriptor[];
}

/** Metadata for a page that must not be indexed, such as a missing provider: no canonical, no alternates. */
export function noIndexMeta(locale: Locale, title: string) {
	return [
		{ title },
		{ name: 'robots', content: 'noindex' },
		{ name: 'description', content: messages[locale].directoryNotFoundBody },
	] satisfies MetaDescriptor[];
}

/**
 * Serialises JSON-LD for an inline `<script>`. JSON.stringify leaves `<`, `>` and `&` alone, so a name such as
 * `</script><script>...` would close the block and run. Escaping them (and the two line separators that
 * break old JavaScript parsers) as \uXXXX keeps the JSON equal and the HTML inert.
 */
export function serializeJsonLd(data: unknown): string {
	return JSON.stringify(data).replace(
		/[<>&\u2028\u2029]/g,
		(character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
	);
}

/**
 * NRPZS lists individual practices ("Samostatná ordinace lékaře ...") next to facilities such as hospitals.
 * A practice is also a Physician for schema.org; every other type is only a MedicalClinic.
 */
export function isPractitionerPractice(providerType: string): boolean {
	return /ordinace/iu.test(providerType);
}

function postalAddress(provider: DirectoryProvider): PostalAddress {
	const { address } = provider;
	const street = [address.street, address.houseNumber].filter(Boolean).join(' ');
	return {
		'@type': 'PostalAddress',
		addressLocality: address.municipality,
		addressRegion: address.region,
		postalCode: address.postalCode,
		addressCountry: address.countryCode,
		...(street ? { streetAddress: street } : {}),
	};
}

/** MedicalClinic for every provider, plus Physician for practitioner practices, in one @graph. */
export function providerJsonLd(provider: DirectoryProvider, pageUrl: string): Graph {
	const shared = {
		name: provider.name,
		address: postalAddress(provider),
		url: pageUrl,
		...(provider.contacts.phone ? { telephone: provider.contacts.phone } : {}),
		...(provider.contacts.email ? { email: provider.contacts.email } : {}),
		...(provider.contacts.website ? { sameAs: provider.contacts.website } : {}),
		...(provider.geo
			? {
					geo: {
						'@type': 'GeoCoordinates' as const,
						latitude: provider.geo.latitude,
						longitude: provider.geo.longitude,
					},
				}
			: {}),
	};
	const clinic: MedicalClinic = { '@type': 'MedicalClinic', '@id': `${pageUrl}#clinic`, ...shared };
	const graph: (MedicalClinic | Physician)[] = [clinic];
	if (isPractitionerPractice(provider.providerType)) {
		const physician: Physician = {
			'@type': 'Physician',
			'@id': `${pageUrl}#physician`,
			...shared,
		};
		graph.push(physician);
	}
	return { '@context': 'https://schema.org', '@graph': graph };
}

export function listJsonLd(items: { name: string; url: string }[]): WithContext<ItemList> {
	return {
		'@context': 'https://schema.org',
		'@type': 'ItemList',
		itemListElement: items.map((item, index) => ({
			'@type': 'ListItem',
			position: index + 1,
			name: item.name,
			url: item.url,
		})),
	};
}
