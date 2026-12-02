import { useDispatch, useSelector } from 'react-redux';
import { useLocale } from '~/i18n';
import type { RootState } from '~/store';
import { Announcer, ConnectionLine } from './live-parts';
import { callNextRequested } from './scheduling-slice';

/**
 * The clinician's WaitingRoom: the Station's queue in calling order (urgency, then wait), live over SSE, and the
 * button that calls the next patient. One call opens the Encounter; the queue below changes for everyone at once.
 */
export function SchedulePage() {
	const { t, locale } = useLocale();
	const dispatch = useDispatch();
	const station = useSelector((state: RootState) => state.scheduling.station);
	const announcement = useSelector((state: RootState) => state.scheduling.announcement);
	const stationId = station.stationId;
	return (
		<>
			<header className="page-head">
				<h1>{t.scheduleTitle}</h1>
			</header>
			<section className="panel" aria-labelledby="queue-title">
				<h2 id="queue-title">{t.scheduleQueueTitle}</h2>
				<ConnectionLine connection={station.connection} kind="queue" />
				{station.failed && !station.loaded ? <p role="alert">{t.scheduleLoadFailed}</p> : null}
				<p>
					<button
						type="button"
						className="btn btn-primary"
						aria-disabled={station.calling || !stationId}
						onClick={() => {
							if (stationId && !station.calling) dispatch(callNextRequested({ stationId }));
						}}
					>
						{station.calling ? t.scheduleCalling : t.scheduleCallNext}
					</button>{' '}
					<span className="alert-meta">{t.scheduleWaitingCount(station.queue.length)}</span>
				</p>
				{station.lastCalled ? (
					<p className="queue-called" data-testid="last-called">
						{station.lastCalled.name ? t.scheduleCalled(station.lastCalled.name) : t.scheduleCalledUnknown}
					</p>
				) : null}
				{station.loaded && station.queue.length === 0 ? <p>{t.scheduleEmpty}</p> : null}
				{station.queue.length > 0 ? (
					<table className="queue-table">
						<thead>
							<tr>
								<th scope="col">{t.scheduleColPosition}</th>
								<th scope="col">{t.scheduleColPatient}</th>
								<th scope="col">{t.scheduleColUrgency}</th>
								<th scope="col">{t.scheduleColArrived}</th>
							</tr>
						</thead>
						<tbody>
							{station.queue.map((entry, index) => (
								<tr key={entry.appointmentId}>
									<td>{index + 1}</td>
									<th scope="row">{entry.patientName}</th>
									<td>{t.scheduleUrgency(entry.urgency)}</td>
									<td>{new Date(entry.arrivedAt).toLocaleTimeString(locale, { timeStyle: 'short' })}</td>
								</tr>
							))}
						</tbody>
					</table>
				) : null}
			</section>
			<Announcer announcement={announcement} />
		</>
	);
}
