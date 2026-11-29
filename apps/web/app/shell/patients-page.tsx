import { useLocale } from '~/i18n';

/**
 * The Patients page: a real destination for the Patients menu entry. The list itself is backed by the
 * GraphQL Relay connection (apps/api), wired into the saga layer in a later slice.
 */
export function PatientsPage() {
	const { t } = useLocale();
	return (
		<>
			<header className="page-head">
				<h1>{t.patientsTitle}</h1>
			</header>
			<section className="panel">
				<p>{t.patientsEmpty}</p>
			</section>
		</>
	);
}
