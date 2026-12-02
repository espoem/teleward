import { useLocale, type Messages } from '~/i18n';
import type { Connection } from '~/sse/sse-stream';
import { TileStateMark } from '~/shell/status-mark';
import type { SchedulingAnnouncement } from './scheduling-slice';

const NOTE = {
	waiting: {
		connecting: 'waitingFeedConnecting',
		live: 'waitingFeedLive',
		reconnecting: 'waitingFeedReconnecting',
		offline: 'waitingFeedOffline',
	},
	queue: {
		connecting: 'alertsFeedConnecting',
		live: 'alertsFeedLive',
		reconnecting: 'alertsFeedReconnecting',
		offline: 'alertsFeedOffline',
	},
} as const satisfies Record<string, Record<Connection, keyof Messages>>;

/** The state of a live feed as a shape and a word, with a sentence under it. */
export function ConnectionLine({ connection, kind }: { connection: Connection; kind: keyof typeof NOTE }) {
	const { t } = useLocale();
	return (
		<p className="alert-feed">
			{connection === 'connecting' ? (
				<span className="mark mark-reconnecting">{t.feedStateConnecting}</span>
			) : (
				<TileStateMark state={connection} />
			)}{' '}
			<span>{t[NOTE[kind][connection]]}</span>
		</p>
	);
}

function textOf(t: Messages, announcement: SchedulingAnnouncement | undefined): string {
	switch (announcement?.kind) {
		case undefined:
			return '';
		case 'booked':
			return t.announceBooked;
		case 'position':
			return t.announcePosition(announcement.position);
		case 'called':
			return t.announceCalled;
		case 'left':
			return t.announceLeft;
		case 'queue':
			return t.announceQueue(announcement.waiting);
		case 'calledNext':
			return t.announceCalledNext(announcement.name);
		case 'nobodyWaiting':
			return t.announceNobody;
		case 'failed':
			return t.announceFailed;
	}
}

/**
 * The page's one polite live region, mounted for the whole life of the page: assistive technology announces a change
 * of text in an existing region, so only its text changes. `key` remounts nothing; it only makes the same words
 * twice a change (the region is cleared by the new text replacing the old).
 */
export function Announcer({ announcement }: { announcement: SchedulingAnnouncement | undefined }) {
	const { t } = useLocale();
	return (
		<p role="status" className="sr-only" data-key={announcement?.key}>
			{textOf(t, announcement)}
		</p>
	);
}
