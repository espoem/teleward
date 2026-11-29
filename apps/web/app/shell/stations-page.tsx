import { useLocale } from '~/i18n';
import { SeverityMark, TileStateMark, VitalMark, severities, tileStates, vitals } from './status-mark';

/**
 * The Stations page until the monitoring slices land: the heading, an empty rack (no invented Beds or readings)
 * and the status key that teaches the shapes and labels the rack and tiles will use.
 */
export function StationsPage() {
	const { t } = useLocale();
	return (
		<>
			<header className="page-head">
				<h1>{t.stationsTitle}</h1>
			</header>
			<section className="rack" aria-labelledby="rack-title">
				<h2 id="rack-title">{t.rackTitle}</h2>
				<p>{t.rackEmpty}</p>
			</section>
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
