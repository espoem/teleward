import { Link } from 'react-router';
import { signIn } from '~/auth';
import { directoryPath } from '~/directory/seo';
import { LOCALES, useLocale } from '~/i18n';

// The page is a button that needs the browser (PKCE), so the server renders only a fallback and the real page
// appears once React has hydrated. Otherwise a click on a server-rendered button before hydration is lost.
export function clientLoader() {
	return null;
}
clientLoader.hydrate = true as const;

export function HydrateFallback() {
	const { t } = useLocale();
	return (
		<main className="entry-shell" aria-busy="true">
			<section className="entry-card">
				<h1>{t.appName}</h1>
				<p>{t.loading}</p>
			</section>
		</main>
	);
}

/**
 * V1-B Focus-First Night Desk entry surface: calm sign-in (Cognito PKCE, in-memory tokens only per ADR 0003),
 * direct link to the public NRPZS Directory, and dev-only role onboarding hints strictly gated by `import.meta.env.DEV`.
 */
export function HomeEntry({ showDevHints = import.meta.env.DEV }: { showDevHints?: boolean }) {
	const { locale, setLocale, t } = useLocale();
	return (
		<main className="entry-shell">
			<section className="entry-card" aria-labelledby="entry-title">
				<header className="entry-head">
					<h1 id="entry-title">{t.appName}</h1>
					<label className="field entry-lang">
						<span className="sr-only">{t.language}</span>
						<select
							aria-label={t.language}
							value={locale}
							onChange={(event) => setLocale(LOCALES.find((code) => code === event.target.value) ?? 'en')}
						>
							{LOCALES.map((code) => (
								<option key={code} value={code}>
									{code.toUpperCase()}
								</option>
							))}
						</select>
					</label>
				</header>
				<p className="entry-summary">{t.homeSummary}</p>
				<p className="entry-prompt">{t.signInPrompt}</p>
				<div className="entry-actions">
					<button type="button" className="btn btn-primary" onClick={() => void signIn()}>
						{t.signIn}
					</button>
					<Link to={directoryPath(locale)} className="btn entry-link">
						{t.homeDirectoryLink}
					</Link>
				</div>
				{showDevHints ? (
					<aside className="entry-dev" aria-label={t.homeDevTitle}>
						<h2>{t.homeDevTitle}</h2>
						<p className="entry-dev-note">{t.homeDevNote}</p>
						<ul className="entry-dev-list">
							<li>
								<code>doctor@teleward.local</code> / <code>nurse@teleward.local</code> — {t.homeDevClinician}
							</li>
							<li>
								<code>patient@teleward.local</code> — {t.homeDevPatient}
							</li>
						</ul>
					</aside>
				) : null}
			</section>
		</main>
	);
}

export default function Home() {
	return <HomeEntry />;
}
