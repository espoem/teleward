import { redirect, useLoaderData } from 'react-router';
import type { Route } from './+types/callback';
import { completeSignIn } from '~/auth';
import { useLocale } from '~/i18n';

export async function clientLoader({ request }: Route.ClientLoaderArgs) {
	try {
		await completeSignIn(new URL(request.url));
	} catch {
		// Library and validation errors can echo response parameters such as the code, so the page shows a fixed message.
		return { failed: true as const };
	}
	return redirect('/signed-in');
}

export default function Callback() {
	const { failed } = useLoaderData<typeof clientLoader>();
	const { t } = useLocale();
	return (
		<main className="notice">
			<h1>{t.signInFailedTitle}</h1>
			{failed ? <p role="alert">{t.signInFailedBody}</p> : null}
			<a href="/">{t.backToStart}</a>
		</main>
	);
}
