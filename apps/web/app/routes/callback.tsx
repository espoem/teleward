import { redirect, useLoaderData } from 'react-router';
import type { Route } from './+types/callback';
import { completeSignIn } from '~/auth';

export async function clientLoader({ request }: Route.ClientLoaderArgs) {
	try {
		await completeSignIn(new URL(request.url));
	} catch {
		// Library and validation errors can echo response parameters such as the code, so show a fixed message.
		return { failure: 'Sign-in could not be completed. Start again.' };
	}
	return redirect('/signed-in');
}

export default function Callback() {
	const { failure } = useLoaderData<typeof clientLoader>();
	return (
		<main className="notice">
			<h1>Sign-in failed</h1>
			<p role="alert">{failure}</p>
			<a href="/">Back to the start</a>
		</main>
	);
}
