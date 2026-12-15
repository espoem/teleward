import { Link, useLoaderData } from 'react-router';
import type { Route } from './+types/detail';
import { fetchProvider } from '~/directory/api.server';
import { publicOrigin } from '~/directory/env.server';
import { Attribution, DirectoryError, JsonLd, LanguageSwitch, SourceNotice } from '~/directory/components';
import { directoryPath, noIndexMeta, pageMeta, parseLocale, providerJsonLd } from '~/directory/seo';
import { messages, useLocale } from '~/i18n';

export async function loader({ request, params }: Route.LoaderArgs) {
	const locale = parseLocale(params.lang);
	if (!locale) throw new Response(null, { status: 404 });
	// A missing provider throws a 404 Response, so the page is a real 404 with no canonical (see meta and ErrorBoundary).
	const provider = await fetchProvider(params.id);
	return { baseUrl: publicOrigin(request), locale, provider };
}

export function meta({ loaderData, params }: Route.MetaArgs) {
	const locale = parseLocale(params.lang) ?? 'en';
	const t = messages[locale];
	if (!loaderData) return noIndexMeta(locale, t.directoryNotFoundTitle);
	const { baseUrl, provider } = loaderData;
	return pageMeta({
		baseUrl,
		locale,
		id: provider.id,
		title: provider.name,
		description: t.directoryDetailMetaDescription(provider.name),
	});
}

/** Only allow http(s) URLs in clickable provider website links so untrusted schemes cannot execute. */
function safeWebsiteUrl(url: string | null | undefined): string | undefined {
	if (!url) return undefined;
	try {
		const parsed = new URL(url);
		return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : undefined;
	} catch {
		return undefined;
	}
}

export default function DirectoryDetail() {
	const { baseUrl, locale, provider } = useLoaderData<typeof loader>();
	const { t } = useLocale();
	const { address, contacts } = provider;
	const street = [address.street, address.houseNumber].filter(Boolean).join(' ');
	const websiteHref = safeWebsiteUrl(contacts.website);
	return (
		<main className="directory">
			<header className="directory-head">
				<div>
					<h1>{provider.name}</h1>
					<p className="directory-sub">
						<strong>{t.directoryProviderType}:</strong> {provider.providerType}
					</p>
				</div>
				<nav className="directory-nav" aria-label={t.directoryNavLabel}>
					<LanguageSwitch path={(target) => directoryPath(target, provider.id)} />
					<Link to="/" className="btn entry-link">
						{t.directorySignInLink}
					</Link>
				</nav>
			</header>
			<div className="directory-detail-card">
				<section>
					<h2>{t.directorySpecialties}</h2>
					<ul className="directory-detail-list">
						{provider.specialties.map((specialty) => (
							<li key={specialty}>{specialty}</li>
						))}
					</ul>
				</section>
				<section>
					<h2>{t.directoryMunicipality}</h2>
					<p>
						{street ? `${street}, ` : ''}
						{address.municipality}, {address.postalCode}
					</p>
				</section>
				<section>
					<h2>{t.directoryContacts}</h2>
					{contacts.phone ? <p>{contacts.phone}</p> : null}
					{contacts.email ? <p>{contacts.email}</p> : null}
					{websiteHref ? (
						<p>
							<a href={websiteHref} rel="noopener noreferrer nofollow">
								{contacts.website}
							</a>
						</p>
					) : null}
				</section>
			</div>
			<SourceNotice acknowledgement={provider.attribution.acknowledgement} />
			<Attribution />
			<Link to={directoryPath(locale)} className="btn entry-link directory-next">
				{t.directoryBackToList}
			</Link>
			<JsonLd data={providerJsonLd(provider, `${baseUrl}${directoryPath(locale, provider.id)}`)} />
		</main>
	);
}

export const ErrorBoundary = DirectoryError;
