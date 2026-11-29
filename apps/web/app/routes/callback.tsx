import { redirect, useLoaderData } from 'react-router';
import type { Route } from './+types/callback';
import { completeSignIn } from '~/auth';

export async function clientLoader({ request }: Route.ClientLoaderArgs) {
	try {
		await completeSignIn(new URL(request.url));
	} catch (error) {
		return { failure: error instanceof Error ? error.message : 'Sign-in failed.' };
	}
	return redirect('/signed-in');
}

export default function Callback() {
	const { failure } = useLoaderData<typeof clientLoader>();
	return (
		<main>
			<h1>Sign-in failed</h1>
			<p role="alert">{failure}</p>
			<a href="/">Back to the start</a>
		</main>
	);
}
