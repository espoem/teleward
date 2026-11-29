import { redirect, useLoaderData } from 'react-router';
import { getSession, signOut } from '~/auth';

export function clientLoader() {
	const session = getSession();
	if (!session) throw redirect('/');
	return { role: session.role, email: session.email };
}

export default function SignedIn() {
	const { role, email } = useLoaderData<typeof clientLoader>();
	return (
		<main>
			<h1>Signed in</h1>
			<p>Role: {role}</p>
			{email ? <p>User: {email}</p> : null}
			<button type="button" onClick={signOut}>
				Sign out
			</button>
		</main>
	);
}
