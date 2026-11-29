import { useEffect, useState } from 'react';
import { Provider } from 'react-redux';
import { Links, Meta, Outlet, Scripts } from 'react-router';
import type { Route } from './+types/root';
import { LocaleProvider } from '~/i18n';
import { createAppStore } from '~/store';
import appStyles from './styles/app.css?url';

export const links: Route.LinksFunction = () => [{ rel: 'stylesheet', href: appStyles }];

export function Layout({ children }: { children: React.ReactNode }) {
	return (
		<html lang="en">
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
	const [app] = useState(() => createAppStore());
	// Cancels the root saga, and with it every open Stream, when the app unmounts.
	useEffect(() => app.stop, [app]);
	return (
		<Provider store={app.store}>
			<LocaleProvider>
				<Outlet />
			</LocaleProvider>
		</Provider>
	);
}
