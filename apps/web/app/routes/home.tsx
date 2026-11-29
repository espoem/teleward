import { signIn } from '~/auth';
import { useLocale } from '~/i18n';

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
