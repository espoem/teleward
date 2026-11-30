import { Link, isRouteErrorResponse, useRouteError } from 'react-router';
import { useLocale } from '~/i18n';
import { directoryPath, serializeJsonLd } from './seo';

/** Inline JSON-LD. Always goes through serializeJsonLd so provider text cannot close the script tag. */
export function JsonLd({ data }: { data: unknown }) {
	return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }} />;
}

/** The NRPZS CC BY 4.0 and EMA notice every Directory page must show. */
export function Attribution() {
	const { t } = useLocale();
	return <p className="directory-attribution">{t.directoryAttribution}</p>;
}

export function LanguageSwitch({ path }: { path: (locale: 'cs' | 'en') => string }) {
	const { locale, t } = useLocale();
	const other = locale === 'cs' ? 'en' : 'cs';
	return (
		<a href={path(other)} hrefLang={other} lang={other}>
			{t.directoryOtherLanguage}
		</a>
	);
}

/** Error boundary for the Directory routes: 404 for a missing provider, a retry notice for everything else. */
export function DirectoryError() {
	const { locale, t } = useLocale();
	const error = useRouteError();
	const notFound = isRouteErrorResponse(error) && error.status === 404;
	return (
		<main className="directory">
			<h1>{notFound ? t.directoryNotFoundTitle : t.directoryUnavailableTitle}</h1>
			<p role="alert">{notFound ? t.directoryNotFoundBody : t.directoryUnavailableBody}</p>
			<Link to={directoryPath(locale)}>{t.directoryBackToList}</Link>
			<Attribution />
		</main>
	);
}
