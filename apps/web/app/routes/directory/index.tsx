import { Form, Link, useLoaderData } from 'react-router';
import type { Route } from './+types/index';
import { LocaleProvider, useLocale } from '~/i18n';
import { fetchDirectoryList, type DirectoryProvider } from '~/directory/api';
import type { WithContext, MedicalClinic } from 'schema-dts';

export async function loader({ request, params }: Route.LoaderArgs) {
	const locale = params.lang === 'cs' ? 'cs' : 'en';
	const url = new URL(request.url);
	const search = url.searchParams.get('q') ?? '';
	const specialty = url.searchParams.get('specialty') ?? '';
	const municipality = url.searchParams.get('municipality') ?? '';
	const result = await fetchDirectoryList({ search, specialty, municipality });
	return { locale, search, specialty, municipality, items: result.items, total: result.total };
}

export function meta({ loaderData }: Route.MetaArgs) {
	const data = loaderData as { locale?: string } | undefined;
	const locale = data?.locale ?? 'en';
	const other = locale === 'cs' ? 'en' : 'cs';
	const base = process.env.PUBLIC_BASE_URL ?? 'https://teleward.example';
	const self = `${base}/${locale}/directory`;
	const alt = `${base}/${other}/directory`;
	return [
		{ title: locale === 'cs' ? 'Adresář poskytovatelů' : 'Provider directory' },
		{ tagName: 'link', rel: 'canonical', href: self },
		{ tagName: 'link', rel: 'alternate', hrefLang: locale, href: self },
		{ tagName: 'link', rel: 'alternate', hrefLang: other, href: alt },
		{ tagName: 'link', rel: 'alternate', hrefLang: 'x-default', href: `${base}/en/directory` },
	];
}

export default function DirectoryIndex() {
	const data = useLoaderData<typeof loader>();
	const locale = data.locale as 'en' | 'cs';
	return (
		<LocaleProvider initialLocale={locale}>
			<DirectoryContent data={data} />
		</LocaleProvider>
	);
}

function DirectoryContent({ data }: { data: Awaited<ReturnType<typeof loader>> }) {
	const { t } = useLocale();
	const jsonLd: WithContext<MedicalClinic> = {
		'@context': 'https://schema.org',
		'@type': 'MedicalClinic',
		name: t.directoryTitle,
	};
	return (
		<main className="directory">
			<h1>{t.directoryTitle}</h1>
			<Form method="get" className="directory-search">
				<input
					type="search"
					name="q"
					defaultValue={data.search}
					placeholder={t.directorySearchPlaceholder}
					aria-label={t.directorySearchPlaceholder}
				/>
				<button type="submit" className="btn btn-primary">
					{t.directorySearchButton}
				</button>
			</Form>
			{data.items.length === 0 ? <p>{t.directoryNoResults}</p> : null}
			<ul className="directory-list">
				{data.items.map((item: DirectoryProvider) => (
					<li key={item.id}>
						<Link to={`/${data.locale}/directory/${item.id}`}>{item.name}</Link>
						<span className="directory-meta">{item.providerType}</span>
					</li>
				))}
			</ul>
			<p className="directory-attribution">{t.directoryAttribution}</p>
			<script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
		</main>
	);
}
