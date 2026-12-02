import { useLoaderData } from 'react-router';
import { getSession } from '~/auth';
import { PatientHomePage } from '~/scheduling/patient-pages';
import { StationsPage } from '~/shell/stations-page';

export function clientLoader() {
	return { role: getSession()?.role };
}

/** The signed-in start page: the Stations for a clinician, the booking page for a patient. */
export default function Stations() {
	const { role } = useLoaderData<typeof clientLoader>();
	return role === 'patient' ? <PatientHomePage /> : <StationsPage />;
}
