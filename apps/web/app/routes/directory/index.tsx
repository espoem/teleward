import { Form, Link, useLoaderData } from 'react-router';
import * as z from 'zod/mini';
import type { Route } from './+types/index';
import { fetchProviders } from '~/directory/api.server';
import { publicOrigin } from '~/directory/env.server';
import { Attribution, DirectoryError, JsonLd, LanguageSwitch } from '~/directory/components';
import { directoryPath, listJsonLd, noIndexMeta, pageMeta, parseLocale } from '~/directory/seo';
import { messages, useLocale } from '~/i18n';

// Same rule as the api: at most 100 characters, no C0, DEL or C1 control characters, not blank (empty is "no filter").
const CONTROL_CHARACTER = /\p{Cc}/u; // Unicode control category: C0, DEL and C1
const text = z.optional(
	z.string().check(
		z.maxLength(100),
		z.refine((value) => !CONTROL_CHARACTER.test(value)),
		z.refine((value) => value === '' || value.trim() !== ''),
	),
);
const cursor = z.optional(z.string().check(z.maxLength(1000)));
const Query = z.object({ q: text, specialty: text, municipality: text, after: cursor });

export async function loader({ request, params }: Route.LoaderArgs) {
	const locale = parseLocale(params.lang);
	if (!locale) throw new Response(null, { status: 404 });
	const { searchParams } = new URL(request.url);
	const parsed = z.safeParse(Query, {
		q: searchParams.get('q') ?? undefined,
		specialty: searchParams.get('specialty') ?? undefined,
		municipality: searchParams.get('municipality') ?? undefined,
		after: searchParams.get('after') ?? undefined,
	});
	if (!parsed.success) throw new Response(null, { status: 400 });
	const { q, specialty, municipality, after } = parsed.data;
	const page = await fetchProviders({
		...(q ? { search: q } : {}),
		...(specialty ? { specialty } : {}),
		...(municipality ? { municipality } : {}),
		...(after ? { after } : {}),
	});
	return {
		baseUrl: publicOrigin(request),
		locale,
		q: q ?? '',
		specialty: specialty ?? '',
		municipality: municipality ?? '',
		page,
	};
}

export function meta({ loaderData, params }: Route.MetaArgs) {
	const locale = parseLocale(params.lang) ?? 'en';
	const t = messages[locale];
	if (!loaderData) return noIndexMeta(locale, t.directoryUnavailableTitle);
	return pageMeta({
		baseUrl: loaderData.baseUrl,
		locale,
		title: t.directoryTitle,
		description: t.directoryMetaDescription,
	});
}

export default function DirectoryIndex() {
	const { baseUrl, locale, q, specialty, municipality, page } = useLoaderData<typeof loader>();
	const { t } = useLocale();
	const itemUrl = (id: string) => `${baseUrl}${directoryPath(locale, id)}`;
	return (
		<main className="directory">
			<header className="directory-head">
				<div>
					<h1>{t.directoryTitle}</h1>
					<p className="directory-sub">{t.directorySubtitle}</p>
				</div>
				<nav className="directory-nav" aria-label={t.directoryNavLabel}>
					<LanguageSwitch path={(target) => directoryPath(target)} />
					<Link to="/" className="btn entry-link">
						{t.directorySignInLink}
					</Link>
				</nav>
			</header>
			<Form method="get" className="directory-search" role="search" aria-label={t.directorySearchLabel}>
				<input
					type="search"
					name="q"
					defaultValue={q}
					placeholder={t.directorySearchPlaceholder}
					aria-label={t.directorySearchPlaceholder}
					maxLength={100}
				/>
				<input
					type="search"
					name="specialty"
					defaultValue={specialty}
					aria-label={t.directorySpecialties}
					placeholder={t.directorySpecialties}
					maxLength={100}
				/>
				<input
					type="search"
					name="municipality"
					defaultValue={municipality}
					aria-label={t.directoryMunicipality}
					placeholder={t.directoryMunicipality}
					maxLength={100}
				/>
				<button type="submit" className="btn btn-primary">
					{t.directorySearchButton}
				</button>
			</Form>
			<p className="directory-total">{t.directoryTotal(page.total)}</p>
			{page.items.length === 0 ? <p className="directory-empty">{t.directoryNoResults}</p> : null}
			<ul className="directory-list">
				{page.items.map((item) => (
					<li key={item.id} className="directory-card">
						<Link to={directoryPath(locale, item.id)} className="directory-card-link">
							{item.name}
						</Link>
						<span className="directory-meta">{item.providerType}</span>
					</li>
				))}
			</ul>
			{page.nextCursor ? (
				<Link
					rel="next"
					className="btn entry-link directory-next"
					to={{
						search: new URLSearchParams({
							...(q ? { q } : {}),
							...(specialty ? { specialty } : {}),
							...(municipality ? { municipality } : {}),
							after: page.nextCursor,
						}).toString(),
					}}
				>
					{t.directoryNextPage}
				</Link>
			) : null}
			<Attribution />
			<JsonLd data={listJsonLd(page.items.map((item) => ({ name: item.name, url: itemUrl(item.id) })))} />
		</main>
	);
}

export const ErrorBoundary = DirectoryError;
