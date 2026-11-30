import { useCallback, useEffect, useState } from 'react';
import { getSession } from '~/auth';
import { acknowledgeAlert as ack } from '~/graphql/acknowledge-alert-client';
import { fetchAlerts, type AlertRow } from '~/graphql/alerts-client';
import { SeverityMark } from '~/shell/status-mark';
import { useLocale } from '~/i18n';

/**
 * Alerts page: lists Alerts for a station and lets a clinician acknowledge one. The acknowledge button is a
 * real button (keyboard operable) and the result is announced through aria-live.
 */
export function AlertsPage() {
	const { t } = useLocale();
	const [alerts, setAlerts] = useState<AlertRow[]>([]);
	const [announcement, setAnnouncement] = useState('');
	const [busy, setBusy] = useState<string | null>(null);

	const load = useCallback(async () => {
		try {
			const rows = await fetchAlerts(getSession()?.accessToken ?? '');
			setAlerts(rows);
		} catch {
			// keep previous
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	async function handleAcknowledge(id: string) {
		setBusy(id);
		try {
			const result = await ack(getSession()?.accessToken ?? '', id);
			if (result) {
				setAlerts((current) =>
					current.map((a) =>
						a.id === id ? { ...a, acknowledgedBy: result.acknowledgedBy, acknowledgedAt: result.acknowledgedAt } : a,
					),
				);
				setAnnouncement(t.alertAcknowledged);
			}
		} catch {
			setAnnouncement(t.alertAcknowledgeFailed);
		} finally {
			setBusy(null);
		}
	}

	return (
		<>
			<header className="page-head">
				<h1>{t.navAlerts}</h1>
			</header>
			<section className="panel" aria-live="polite">
				<div aria-live="assertive" className="sr-only">
					{announcement}
				</div>
				{alerts.length === 0 ? (
					<p>{t.alertsEmpty}</p>
				) : (
					<ul>
						{alerts.map((alert) => (
							<li key={alert.id}>
								<SeverityMark
									severity={(alert.severity as 'normal' | 'warning' | 'critical' | 'advisory') ?? 'advisory'}
								/>
								<span>{alert.severity}</span>
								{!alert.acknowledgedBy && (
									<button type="button" disabled={busy === alert.id} onClick={() => void handleAcknowledge(alert.id)}>
										{t.acknowledge}
									</button>
								)}
								{alert.acknowledgedBy && <span>{t.acknowledgedBy(alert.acknowledgedBy)}</span>}
							</li>
						))}
					</ul>
				)}
			</section>
		</>
	);
}
