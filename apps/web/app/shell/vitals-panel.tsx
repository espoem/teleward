import { useSelector } from 'react-redux';
import { useLocale } from '~/i18n';
import type { RootState } from '~/store';
import { SeverityMark, VitalMark, vitals } from './status-mark';

/**
 * The live vital signs of the Station: the newest reading of each vital with its unit and how far it is from normal
 * (a shape, a colour and a word). A vital with no reading yet says so.
 */
export function VitalsPanel() {
	const { t } = useLocale();
	const readings = useSelector((state: RootState) => state.monitoring.vitals);
	return (
		<section className="panel" aria-labelledby="vitals-title">
			<h2 id="vitals-title">{t.vitalsTitle}</h2>
			<ul className="vitals-list">
				{vitals.map((vital) => {
					const reading = readings[vital];
					return (
						<li key={vital} className="vitals-row">
							<VitalMark vital={vital} />
							{reading ? (
								<>
									<span className="vitals-value">
										{reading.value}
										{reading.unit ? <span className="vitals-unit"> {reading.unit}</span> : null}
									</span>
									{reading.severity ? <SeverityMark severity={reading.severity} /> : <span>{t.vitalsNoThreshold}</span>}
								</>
							) : (
								<span className="vitals-value">{t.vitalsEmpty}</span>
							)}
						</li>
					);
				})}
			</ul>
		</section>
	);
}
