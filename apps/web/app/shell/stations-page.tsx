import { useEffect } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { consultationsWatchRequested, consultationsWatchStopped } from '~/consultation/consultations-slice';
import { useLocale } from '~/i18n';
import type { RootState } from '~/store';
import { BedGrid } from '~/stream/bed-grid';
import { DEMO_BEDS, DEMO_STATION_ID, patientTileOf } from '~/stream/beds';
import { SeverityMark, TileStateMark, VitalMark, severities, tileStates, vitals } from './status-mark';
import { VitalsPanel } from './vitals-panel';

/**
 * The Stations page until the monitoring slices land: the heading, the rack with the live Bed grid (no invented
 * readings) and the status key that teaches the shapes and labels the rack and tiles use.
 */
export function StationsPage() {
	const { t } = useLocale();
	const dispatch = useDispatch();
	const consultations = useSelector((state: RootState) => state.consultations.items);
	// The patient tiles follow the Station's in-progress consultations while this page is open.
	useEffect(() => {
		dispatch(consultationsWatchRequested({ stationId: DEMO_STATION_ID }));
		return () => {
			dispatch(consultationsWatchStopped());
		};
	}, [dispatch]);
	return (
		<>
			<header className="page-head">
				<h1>{t.stationsTitle}</h1>
			</header>
			<section className="rack" aria-labelledby="rack-title">
				<h2 id="rack-title">{t.rackTitle}</h2>
				<BedGrid beds={[...DEMO_BEDS, ...consultations.map((c) => patientTileOf(c.encounterId))]} />
			</section>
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
