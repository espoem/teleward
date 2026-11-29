import { Link, useLoaderData } from 'react-router';
import type { Route } from './+types/detail';
import { LocaleProvider, useLocale } from '~/i18n';
import { fetchDirectoryDetail } from '~/directory/api';
import type { WithContext, MedicalClinic } from 'schema-dts';

export async function loader({ params }: Route.LoaderArgs) {
	const locale = params.lang === 'cs' ? 'cs' : 'en';
	const provider = await fetchDirectoryDetail(params.id ?? '');
	return { locale, provider };
}

export function meta({ loaderData }: Route.MetaArgs) {
	const data = loaderData as { locale?: string; provider?: { id?: string; name?: string } | null } | undefined;
	const locale = data?.locale ?? 'en';
	const other = locale === 'cs' ? 'en' : 'cs';
	const base = process.env.PUBLIC_BASE_URL ?? 'https://teleward.example';
	const id = data?.provider?.id ?? '';
	const self = `${base}/${locale}/directory/${id}`;
	const alt = `${base}/${other}/directory/${id}`;
	return [
		{ title: data?.provider?.name ?? (locale === 'cs' ? 'Detail poskytovatele' : 'Provider detail') },
		{ tagName: 'link', rel: 'canonical', href: self },
		{ tagName: 'link', rel: 'alternate', hrefLang: locale, href: self },
		{ tagName: 'link', rel: 'alternate', hrefLang: other, href: alt },
		{ tagName: 'link', rel: 'alternate', hrefLang: 'x-default', href: `${base}/en/directory/${id}` },
	];
}

export default function DirectoryDetail() {
	const data = useLoaderData<typeof loader>();
	const locale = data.locale as 'en' | 'cs';
	return (
		<LocaleProvider initialLocale={locale}>
			<DetailContent data={data} />
		</LocaleProvider>
	);
}

function DetailContent({ data }: { data: Awaited<ReturnType<typeof loader>> }) {
	const { t } = useLocale();
	const provider = data.provider;
	if (!provider) {
		return (
			<main className="directory">
				<p>{t.directoryNoResults}</p>
				<Link to={`/${data.locale}/directory`}>{t.directoryBackToList}</Link>
			</main>
		);
	}
	const jsonLd: WithContext<MedicalClinic> = {
		'@context': 'https://schema.org',
		'@type': 'MedicalClinic',
		name: provider.name,
		address: {
			'@type': 'PostalAddress',
			addressLocality: provider.address.municipality,
			postalCode: provider.address.postalCode,
			streetAddress: [provider.address.street, provider.address.houseNumber].filter(Boolean).join(' ') || undefined,
			addressCountry: provider.address.countryCode,
		},
		telephone: provider.contacts.phone ?? undefined,
		url: provider.contacts.website ?? undefined,
	};
	return (
		<main className="directory">
			<h1>{provider.name}</h1>
			<p>{provider.providerType}</p>
			<section>
				<h2>{t.directorySpecialties}</h2>
				<ul>
					{provider.specialties.map((s) => (
						<li key={s}>{s}</li>
					))}
				</ul>
			</section>
			<section>
				<h2>{t.directoryMunicipality}</h2>
				<p>
					{provider.address.street ? `${provider.address.street} ${provider.address.houseNumber ?? ''}, ` : ''}
					{provider.address.municipality}, {provider.address.postalCode}
				</p>
			</section>
			<section>
				<h2>{t.directoryContacts}</h2>
				{provider.contacts.phone ? <p>{provider.contacts.phone}</p> : null}
				{provider.contacts.email ? <p>{provider.contacts.email}</p> : null}
				{provider.contacts.website ? (
					<p>
						<a href={provider.contacts.website}>{provider.contacts.website}</a>
					</p>
				) : null}
			</section>
			<p className="directory-attribution">{t.directoryAttribution}</p>
			<Link to={`/${data.locale}/directory`}>{t.directoryBackToList}</Link>
			<script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
		</main>
	);
}
