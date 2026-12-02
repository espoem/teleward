import { useEffect } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Outlet, redirect, useLoaderData } from 'react-router';
import { getSession, signOut } from '~/auth';
import { selectOpenAlertCount, watchRequested, watchStopped } from '~/monitoring/monitoring-slice';
import { isClinician } from '~/shell/menu';
import { Shell } from '~/shell/shell';
import { DEMO_STATION_ID } from '~/stream/beds';

export function clientLoader() {
	const session = getSession();
	if (!session) throw redirect('/');
	return { role: session.role, email: session.email };
}

export default function SignedIn() {
	const { role, email } = useLoaderData<typeof clientLoader>();
	const dispatch = useDispatch();
	const alertCount = useSelector(selectOpenAlertCount);
	// The live feed (Observations and Alerts) runs for the whole signed-in area, so the menu badge and the pages share it.
	// Only a clinician reads a Station; any other role fails closed and opens no stream.
	useEffect(() => {
		if (!isClinician(role)) return;
		dispatch(watchRequested({ stationId: DEMO_STATION_ID }));
		return () => {
			dispatch(watchStopped());
		};
	}, [dispatch, role]);
	return (
		<Shell role={role} email={email} alertCount={alertCount} onSignOut={signOut}>
			<Outlet />
		</Shell>
	);
}
