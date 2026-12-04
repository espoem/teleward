import { useEffect } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Link, useParams } from 'react-router';
import { useLocale, type Messages } from '~/i18n';
import type { RootState } from '~/store';
import { BookingForm } from './booking-form';
import { Announcer, ConnectionLine } from './live-parts';
import type { MyAppointment } from './scheduling-client';
import {
	appointmentsRequested,
	joinRequested,
	patientWatchRequested,
	patientWatchStopped,
	type PatientStatus,
} from './scheduling-slice';

const STATUS_TEXT = {
	proposed: 'statusProposed',
	booked: 'statusBooked',
	arrived: 'statusArrived',
	fulfilled: 'statusFulfilled',
	cancelled: 'statusCancelled',
	noshow: 'statusNoshow',
} as const satisfies Record<MyAppointment['status'], keyof Messages>;

const WAITING_TEXT = {
	'not-arrived': 'waitingStateNotArrived',
	waiting: 'waitingStateWaiting',
	called: 'waitingStateCalled',
	left: 'waitingStateLeft',
} as const satisfies Record<PatientStatus, keyof Messages>;

function MyAppointments() {
	const { t, locale } = useLocale();
	const dispatch = useDispatch();
	const { phase, rows } = useSelector((state: RootState) => state.scheduling.appointments);
	useEffect(() => {
		dispatch(appointmentsRequested());
	}, [dispatch]);
	return (
		<section className="panel" aria-labelledby="mine-title">
			<h2 id="mine-title">{t.myAppointmentsTitle}</h2>
			{phase === 'failed' ? <p role="alert">{t.myAppointmentsFailed}</p> : null}
			{phase === 'loading' && rows.length === 0 ? <p>{t.myAppointmentsLoading}</p> : null}
			{phase === 'ready' && rows.length === 0 ? <p>{t.myAppointmentsEmpty}</p> : null}
			{rows.length > 0 ? (
				<ul className="alert-list">
					{rows.map((row) => {
						const when = new Date(row.start).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
						return (
							<li key={row.id} className="alert-row">
								<span className={`mark mark-appointment-${row.status}`}>{t[STATUS_TEXT[row.status]]}</span>
								<div className="alert-body">
									<p className="alert-reading">{when}</p>
									<p className="alert-meta">{row.reason}</p>
								</div>
								<Link
									className="btn"
									to={`/signed-in/appointments/${row.id}`}
									aria-label={t.appointmentOpenLabel(when)}
								>
									{t.appointmentOpen}
								</Link>
							</li>
						);
					})}
				</ul>
			) : null}
		</section>
	);
}

/** The patient's home: book a Slot, and see the appointments already booked. */
export function PatientHomePage() {
	const { t } = useLocale();
	const announcement = useSelector((state: RootState) => state.scheduling.announcement);
	return (
		<>
			<header className="page-head">
				<h1>{t.patientAreaTitle}</h1>
			</header>
			<BookingForm />
			<MyAppointments />
			<Announcer announcement={announcement} />
		</>
	);
}

/**
 * One appointment as its patient sees it: the way to arrive and join the WaitingRoom, then the live position. The
 * position is a number with a shape and a word; a polite live region announces every change. Nobody else's data is
 * ever on this page: the api sends the patient their own events only.
 */
export function AppointmentPage() {
	const { t } = useLocale();
	const dispatch = useDispatch();
	const { id } = useParams();
	const patient = useSelector((state: RootState) => state.scheduling.patient);
	const announcement = useSelector((state: RootState) => state.scheduling.announcement);
	useEffect(() => {
		if (!id) return;
		dispatch(patientWatchRequested({ appointmentId: id }));
		return () => {
			dispatch(patientWatchStopped());
		};
	}, [dispatch, id]);
	const status = patient.status;
	return (
		<>
			<header className="page-head">
				<h1>{t.waitingTitle}</h1>
				<Link to="/signed-in">{t.waitingBack}</Link>
			</header>
			<section className="panel" aria-labelledby="waiting-title">
				<h2 id="waiting-title" className="sr-only">
					{t.waitingTitle}
				</h2>
				<ConnectionLine connection={patient.connection} kind="waiting" />
				{patient.failed && status === undefined ? <p role="alert">{t.waitingLoadFailed}</p> : null}
				{status ? (
					<p>
						<span className={`mark mark-queue-${status}`}>{t[WAITING_TEXT[status]]}</span>
					</p>
				) : null}
				{status === 'not-arrived' && id ? (
					<>
						<p>{t.waitingNotArrived}</p>
						<button
							type="button"
							className="btn btn-primary"
							aria-disabled={patient.joining}
							onClick={() => {
								if (!patient.joining) dispatch(joinRequested({ appointmentId: id }));
							}}
						>
							{patient.joining ? t.waitingJoining : t.waitingJoin}
						</button>
					</>
				) : null}
				{status === 'waiting' && patient.position !== undefined ? (
					<p className="queue-position">
						<span className="queue-label">{t.waitingPositionLabel}</span>
						<span className="queue-number">{patient.position}</span>
						<span className="sr-only">{t.waitingPosition(patient.position)}</span>
					</p>
				) : null}
				{status === 'called' ? <p className="queue-called">{t.waitingCalled}</p> : null}
				{status === 'called' && patient.encounterId ? (
					<p>
						<Link className="btn btn-primary" to={`/signed-in/consultations/${patient.encounterId}`}>
							{t.consultationOpen}
						</Link>
					</p>
				) : null}
				{status === 'left' ? <p>{t.waitingLeft}</p> : null}
				{patient.failed && status !== undefined ? <p role="alert">{t.waitingFailed}</p> : null}
			</section>
			<Announcer announcement={announcement} />
		</>
	);
}
