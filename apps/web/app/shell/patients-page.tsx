import { useCallback, useEffect, useState } from 'react';
import { getSession } from '~/auth';
import { fetchPatients, type PatientRow } from '~/graphql/patients-client';
import { useLocale } from '~/i18n';

type Load =
	| { status: 'loading' }
	/** `rows` is what the last good load returned; `failed` marks a refresh that then failed (stale). */
	| { status: 'ready'; rows: PatientRow[]; total: number; next: string | undefined; failed: boolean }
	| { status: 'error' };

/**
 * The Patients page: the Patients Relay connection of the api, read with the user's access token, one cursor
 * page at a time. Every state has a shape and a text label: loading and stale (dashed ring), error (hatched
 * square), the list itself and the empty notice.
 */
export function PatientsPage() {
	const { t } = useLocale();
	const [load, setLoad] = useState<Load>({ status: 'loading' });
	const [more, setMore] = useState(false);

	const fetchPage = useCallback((after?: string) => fetchPatients(getSession()?.accessToken ?? '', after), []);

	/** Reloads from the first page. A failure keeps the rows already shown and marks them stale. */
	const refresh = useCallback(async () => {
		setLoad((current) => (current.status === 'ready' ? current : { status: 'loading' }));
		try {
			const page = await fetchPage();
			setLoad({ status: 'ready', rows: page.rows, total: page.total, next: page.next, failed: false });
		} catch {
			setLoad((current) => (current.status === 'ready' ? { ...current, failed: true } : { status: 'error' }));
		}
	}, [fetchPage]);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	async function loadMore() {
		if (load.status !== 'ready' || !load.next) return;
		setMore(true);
		try {
			const page = await fetchPage(load.next);
			setLoad({ ...load, rows: [...load.rows, ...page.rows], total: page.total, next: page.next, failed: false });
		} catch {
			setLoad({ ...load, failed: true });
		} finally {
			setMore(false);
		}
	}

	return (
		<>
			<header className="page-head">
				<h1>{t.patientsTitle}</h1>
			</header>
			<section className="panel" aria-live="polite">
				{load.status === 'loading' && <span className="mark mark-reconnecting">{t.patientsLoading}</span>}
				{load.status === 'error' && (
					<>
						<span className="mark mark-offline">{t.patientsError}</span>
						<p>{t.patientsErrorBody}</p>
						<button type="button" onClick={() => void refresh()}>
							{t.patientsRetry}
						</button>
					</>
				)}
				{load.status === 'ready' && (
					<>
						{load.failed && (
							<>
								<span className="mark mark-reconnecting">{t.patientsStale}</span>
								<p>{t.patientsStaleBody}</p>
							</>
						)}
						{load.rows.length === 0 ? (
							<p>{t.patientsEmpty}</p>
						) : (
							<>
								<table>
									<thead>
										<tr>
											<th scope="col">{t.patientsColName}</th>
											<th scope="col">{t.patientsColBirth}</th>
										</tr>
									</thead>
									<tbody>
										{load.rows.map((row) => (
											<tr key={row.id}>
												<td>{row.name}</td>
												<td>{row.birthDate}</td>
											</tr>
										))}
									</tbody>
								</table>
								<p>{t.patientsTotal(load.rows.length, load.total)}</p>
							</>
						)}
						<div>
							{load.next && (
								<button type="button" disabled={more} onClick={() => void loadMore()}>
									{t.patientsLoadMore}
								</button>
							)}
							<button type="button" onClick={() => void refresh()}>
								{t.patientsRefresh}
							</button>
						</div>
					</>
				)}
			</section>
		</>
	);
}
