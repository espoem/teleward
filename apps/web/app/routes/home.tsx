import { signIn } from '~/auth';
import { useLocale } from '~/i18n';

// The page is a button that needs the browser (PKCE), so the server renders only a fallback and the real page
// appears once React has hydrated. Otherwise a click on a server-rendered button before hydration is lost.
export function clientLoader() {
	return null;
}
clientLoader.hydrate = true as const;

export function HydrateFallback() {
	const { t } = useLocale();
	return (
		<main className="notice" aria-busy="true">
			<h1>{t.appName}</h1>
			<p>{t.loading}</p>
		</main>
	);
}

export default function Home() {
	const { t } = useLocale();
	return (
		<main className="notice">
			<h1>{t.appName}</h1>
			<p>{t.signInPrompt}</p>
			<button type="button" className="btn btn-primary" onClick={() => void signIn()}>
				{t.signIn}
			</button>
		</main>
	);
}
