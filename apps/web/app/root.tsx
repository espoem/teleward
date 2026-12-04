import { useState } from 'react';
import { Provider } from 'react-redux';
import { Links, Meta, Outlet, Scripts, useParams } from 'react-router';
import type { Route } from './+types/root';
import { parseLocale } from '~/directory/seo';
import { LocaleProvider } from '~/i18n';
import { createAppStore } from '~/store';
import { useRum } from '~/telemetry/use-rum';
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
	const [app] = useState(() => createAppStore());
	useRum();
	// The store and its root saga live as long as the page. Cancelling the saga in an effect cleanup would also run
	// when React StrictMode remounts the app in development, and leave the new mount without a saga.
	return (
		<Provider store={app.store}>
			{/* Keyed by the route's locale so a switch between /cs and /en resets the provider. */}
			<LocaleProvider key={locale ?? 'detect'} {...(locale ? { initialLocale: locale } : {})}>
				<Outlet />
			</LocaleProvider>
		</Provider>
	);
}
