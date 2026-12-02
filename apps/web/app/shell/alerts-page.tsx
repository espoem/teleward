import { useEffect, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useLocale, type Messages } from '~/i18n';
import {
	acknowledgeRequested,
	announcementSpoken,
	selectAlerts,
	type Announcement,
	type AlertView,
	type Connection,
} from '~/monitoring/monitoring-slice';
import type { RootState } from '~/store';
import { SeverityMark, TileStateMark, type TileState } from './status-mark';

// The first connection is not a video buffer: it has its own word. It shares the ring shape of "reconnecting".
const FEED_STATE = {
	live: 'live',
	reconnecting: 'reconnecting',
	offline: 'offline',
} as const satisfies Record<Exclude<Connection, 'connecting'>, TileState>;

const FEED_NOTE = {
	connecting: 'alertsFeedConnecting',
	live: 'alertsFeedLive',
	reconnecting: 'alertsFeedReconnecting',
	offline: 'alertsFeedOffline',
} as const satisfies Record<Connection, keyof Messages>;

/** Long enough for the empty text to reach the screen reader before the message replaces it. */
const CLEAR_DELAY_MS = 50;
/** How long a message holds the region before the next one may replace it. */
const ANNOUNCE_SPACING_MS = 500;

const SEVERITY_LABEL = { warning: 'severityWarning', critical: 'severityCritical' } as const;

const readingOf = (alert: Pick<AlertView, 'code' | 'value' | 'unit'>): string =>
	`${alert.code} ${alert.value}${alert.unit ? ` ${alert.unit}` : ''}`;

/** What the polite status region says; the same text for every locale switch of the strings. */
function announcementText(t: Messages, announcement: Announcement | undefined): string {
	if (!announcement) return '';
	if (announcement.kind === 'acknowledged') return t.alertAnnounceAcknowledged;
	if (announcement.kind === 'acknowledgeFailed') return t.alertAnnounceFailed;
	return t.alertAnnounceRaised(t[SEVERITY_LABEL[announcement.severity]].toLowerCase(), readingOf(announcement));
}

/**
 * The text a screen reader should speak, held in one live region that is mounted for the whole life of the page.
 * Assistive technology announces a change of text in an existing live region, not a new node, so the region is
 * never remounted. The queue is spoken one message at a time, first in first out: each clears the region, sets its
 * text a moment later (a change both times, so the same words twice are read twice) and holds it for
 * `ANNOUNCE_SPACING_MS` before the next starts. Two Alerts in one tick or one network chunk are both spoken.
 */
function useAnnouncements(queue: readonly Announcement[], t: Messages): string {
	const dispatch = useDispatch();
	const [spoken, setSpoken] = useState('');
	const head = queue[0];
	const key = head?.key;
	const text = announcementText(t, head);
	useEffect(() => {
		if (key === undefined) return;
		setSpoken('');
		const set = setTimeout(() => setSpoken(text), CLEAR_DELAY_MS);
		const next = setTimeout(() => dispatch(announcementSpoken(key)), CLEAR_DELAY_MS + ANNOUNCE_SPACING_MS);
		return () => {
			clearTimeout(set);
			clearTimeout(next);
		};
		// `text` follows `key`: an announcement is spoken once, in the language it was raised in.
		// oxlint-disable-next-line react-hooks/exhaustive-deps
	}, [key, dispatch]);
	return spoken;
}

function AlertRow({ alert }: { alert: AlertView }) {
	const { t, locale } = useLocale();
	const dispatch = useDispatch();
	const pending = useSelector((state: RootState) => state.monitoring.pending[alert.id] === true);
	const status = useRef<HTMLParagraphElement>(null);
	const pressed = useRef(false);
	const acknowledged = alert.acknowledgedAt !== null;
	const reading = readingOf(alert);

	// The button disappears when the Alert is acknowledged; focus moves to the status line so a keyboard user is not dropped.
	useEffect(() => {
		if (acknowledged && pressed.current) status.current?.focus();
	}, [acknowledged]);

	return (
		<li className="alert-row">
			<SeverityMark severity={alert.severity} />
			<div className="alert-body">
				<p className="alert-reading">{reading}</p>
				<p className="alert-meta">{t.alertsRaisedAt(new Date(alert.createdAt).toLocaleString(locale))}</p>
			</div>
			{acknowledged ? (
				<p ref={status} tabIndex={-1} className="alert-state">
					{t.acknowledgedBy(alert.acknowledgedBy ?? '')}
				</p>
			) : (
				<button
					type="button"
					className="btn"
					aria-label={t.acknowledgeLabel(reading)}
					// Not `disabled`: a disabled button drops keyboard focus while the request runs.
					aria-disabled={pending}
					onClick={() => {
						if (pending) return;
						pressed.current = true;
						dispatch(acknowledgeRequested({ id: alert.id }));
					}}
				>
					{pending ? t.acknowledging : t.acknowledge}
				</button>
			)}
		</li>
	);
}

/**
 * The Alerts page: the Station's Alerts newest first, each with its severity (shape, colour and word), and a real
 * button to acknowledge it. The state of the live feed is a shape and a word too. One polite status region announces
 * new Alerts and the result of an acknowledgement.
 */
export function AlertsPage() {
	const { t } = useLocale();
	const alerts = useSelector(selectAlerts);
	const connection = useSelector((state: RootState) => state.monitoring.connection);
	const loadFailed = useSelector((state: RootState) => state.monitoring.alertsLoadFailed);
	const announcements = useSelector((state: RootState) => state.monitoring.announcements);
	const spoken = useAnnouncements(announcements, t);

	return (
		<>
			<header className="page-head">
				<h1>{t.navAlerts}</h1>
			</header>
			<section className="panel" aria-labelledby="feed-title">
				<h2 id="feed-title" className="sr-only">
					{t.alertsFeedTitle}
				</h2>
				<p className="alert-feed">
					{connection === 'connecting' ? (
						<span className="mark mark-reconnecting">{t.feedStateConnecting}</span>
					) : (
						<TileStateMark state={FEED_STATE[connection]} />
					)}{' '}
					<span>{t[FEED_NOTE[connection]]}</span>
				</p>
				{loadFailed ? (
					<p className="alert-feed" role="alert">
						<strong>{t.alertsLoadFailedTitle}</strong> {t.alertsLoadFailedBody}
					</p>
				) : null}
				{/* One live region for the whole page, mounted once: only its text changes, so every change is read. */}
				<p role="status" className="sr-only">
					{spoken}
				</p>
				{alerts.length === 0 ? (
					<p>{t.alertsEmpty}</p>
				) : (
					<ul className="alert-list">
						{alerts.map((alert) => (
							<AlertRow key={alert.id} alert={alert} />
						))}
					</ul>
				)}
			</section>
		</>
	);
}
