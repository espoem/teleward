import { useEffect, useId, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Link } from 'react-router';
import { consultationsWatchRequested, consultationsWatchStopped } from '~/consultation/consultations-slice';
import { useLocale } from '~/i18n';
import { acknowledgeRequested, selectAlerts } from '~/monitoring/monitoring-slice';
import type { RootState } from '~/store';
import { BedGrid } from '~/stream/bed-grid';
import { DEMO_BEDS, DEMO_STATION_ID, patientTileOf } from '~/stream/beds';
import { SeverityMark, TileStateMark, VitalMark, severities, tileStates, vitals } from './status-mark';
import { VitalsPanel } from './vitals-panel';

/**
 * The Stations page (V1-B Focus-First Night Desk): the live Bed grid with Focus promotion above a calm 360p dock,
 * plus an on-demand slide-over drawer (Escape-to-close with focus restoration) for open Alerts, Vitals and Queue links.
 * Unacknowledged Critical alerts are always surfaced by Shell's persistent top strip even when the drawer is closed.
 */
export function StationsPage() {
	const { t } = useLocale();
	const dispatch = useDispatch();
	const consultations = useSelector((state: RootState) => state.consultations.items);
	const openAlerts = useSelector(selectAlerts).filter((alert) => alert.acknowledgedAt === null);
	const [drawerOpen, setDrawerOpen] = useState(false);
	const drawerId = useId();
	const triggerRef = useRef<HTMLButtonElement>(null);
	const closeRef = useRef<HTMLButtonElement>(null);

	// The patient tiles follow the Station's in-progress consultations while this page is open.
	useEffect(() => {
		dispatch(consultationsWatchRequested({ stationId: DEMO_STATION_ID }));
		return () => {
			dispatch(consultationsWatchStopped());
		};
	}, [dispatch]);

	// Escape closes the slide-over drawer first (capture phase so BedGrid Focus stays intact) and restores focus.
	useEffect(() => {
		if (!drawerOpen) return;
		closeRef.current?.focus();
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== 'Escape') return;
			event.preventDefault();
			event.stopPropagation();
			setDrawerOpen(false);
			triggerRef.current?.focus();
		};
		document.addEventListener('keydown', onKeyDown, true);
		return () => document.removeEventListener('keydown', onKeyDown, true);
	}, [drawerOpen]);

	const closeDrawer = () => {
		setDrawerOpen(false);
		triggerRef.current?.focus();
	};

	return (
		<>
			<header className="page-head">
				<h1>{t.stationsTitle}</h1>
				<button
					ref={triggerRef}
					type="button"
					className="btn"
					aria-expanded={drawerOpen}
					aria-controls={drawerId}
					onClick={() => setDrawerOpen((open) => !open)}
				>
					{t.drawerOpen}
				</button>
			</header>
			<section className="rack" aria-labelledby="rack-title">
				<h2 id="rack-title">{t.rackTitle}</h2>
				<BedGrid beds={[...DEMO_BEDS, ...consultations.map((c) => patientTileOf(c.encounterId))]} />
			</section>
			{drawerOpen ? (
				<aside id={drawerId} role="dialog" aria-modal="false" aria-label={t.drawerTitle} className="night-drawer">
					<header className="night-drawer-head">
						<h2>{t.drawerTitle}</h2>
						<button ref={closeRef} type="button" className="btn" onClick={closeDrawer}>
							{t.drawerClose}
						</button>
					</header>
					<section className="night-drawer-section" aria-label={t.drawerAlertsTitle}>
						<h3>{t.drawerAlertsTitle}</h3>
						{openAlerts.length === 0 ? (
							<p className="alert-meta">{t.drawerNoAlerts}</p>
						) : (
							<ul className="alert-list">
								{openAlerts.map((alert) => {
									const reading = `${alert.code} ${alert.value}${alert.unit ? ` ${alert.unit}` : ''}`;
									return (
										<li key={alert.id} className="alert-row">
											<SeverityMark severity={alert.severity} />
											<span className="alert-reading">{reading}</span>
											<button
												type="button"
												className="btn"
												aria-label={t.acknowledgeLabel(reading)}
												onClick={() => dispatch(acknowledgeRequested({ id: alert.id }))}
											>
												{t.acknowledge}
											</button>
										</li>
									);
								})}
							</ul>
						)}
					</section>
					<nav className="night-drawer-links" aria-label={t.navLabel}>
						<Link to="/signed-in/schedule" className="btn entry-link">
							{t.drawerScheduleLink}
						</Link>
						<Link to="/signed-in/patients" className="btn entry-link">
							{t.drawerPatientsLink}
						</Link>
					</nav>
				</aside>
			) : null}
			<VitalsPanel />
			<section className="panel legend" aria-labelledby="legend-title">
				<h2 id="legend-title" className="sr-only">
					{t.legendTitle}
				</h2>
				<div>
					<h3>{t.legendSeverity}</h3>
					<ul>
						{severities.map((severity) => (
							<li key={severity}>
								<SeverityMark severity={severity} />
							</li>
						))}
					</ul>
				</div>
				<div>
					<h3>{t.legendTileState}</h3>
					<ul>
						{tileStates.map((state) => (
							<li key={state}>
								<TileStateMark state={state} />
							</li>
						))}
					</ul>
				</div>
				<div>
					<h3>{t.legendVitals}</h3>
					<ul>
						{vitals.map((vital) => (
							<li key={vital}>
								<VitalMark vital={vital} />
							</li>
						))}
					</ul>
				</div>
			</section>
		</>
	);
}
