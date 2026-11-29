import { Links, Meta, Outlet, Scripts, useParams } from 'react-router';
import type { Route } from './+types/root';
import { parseLocale } from '~/directory/seo';
import { LocaleProvider } from '~/i18n';
import appStyles from './styles/app.css?url';

export const links: Route.LinksFunction = () => [{ rel: 'stylesheet', href: appStyles }];

export function Layout({ children }: { children: React.ReactNode }) {
	// The Directory names its language in the URL, so the server renders the right <html lang>.
	const locale = parseLocale(useParams().lang) ?? 'en';
	return (
		<html lang={locale}>
			<head>
				<meta charSet="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<meta name="color-scheme" content="light dark" />
				<Meta />
				<Links />
			</head>
			<body>
				{/* No <ScrollRestoration />: it writes scroll positions to sessionStorage, which must stay empty. */}
				{children}
				<Scripts />
			</body>
		</html>
	);
}

export default function App() {
	const locale = parseLocale(useParams().lang);
	return (
		// Keyed by the route's locale so a switch between /cs and /en resets the provider.
		<LocaleProvider key={locale ?? 'detect'} {...(locale ? { initialLocale: locale } : {})}>
			<Outlet />
		</LocaleProvider>
	);
}
