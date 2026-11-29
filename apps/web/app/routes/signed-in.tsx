import { redirect, useLoaderData } from 'react-router';
import { getSession, signOut } from '~/auth';
import { Shell } from '~/shell/shell';
import { StationsPage } from '~/shell/stations-page';

export function clientLoader() {
	const session = getSession();
	if (!session) throw redirect('/');
	// The active Alert count has no source before the Alerts slice (ticket 11): 0 until then.
	return { role: session.role, email: session.email, alertCount: 0 };
}

export default function SignedIn() {
	const { role, email, alertCount } = useLoaderData<typeof clientLoader>();
	return (
		<Shell role={role} email={email} alertCount={alertCount} onSignOut={signOut}>
			<StationsPage />
		</Shell>
	);
}
