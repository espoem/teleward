import * as z from 'zod/mini';
import { slotStartsBetween } from '@teleward/scheduling-protocol';

export interface SlotOption {
	/** The Slot start as the UTC instant the api takes. */
	value: string;
	/** The same instant in the viewer's own time zone. In a zone like Nepal (+05:45) that reads :15 and :45. */
	label: string;
}

/** The start of a local calendar day. `Date` would read a two-digit year as 19xx, so the year is set explicitly. */
function localMidnight(year: number, month: number, day: number): Date {
	const date = new Date(0);
	date.setFullYear(year, month, day);
	date.setHours(0, 0, 0, 0);
	return date;
}

/**
 * The Slots that start on one local day (`YYYY-MM-DD`, the value of a date input), and only those: the api accepts a
 * Slot that starts on the hour or half hour of UTC, which is not the hour or half hour on a local clock in every
 * time zone, so the form offers the valid instants instead of asking for a local time. A day with a clock change has
 * 46 or 50 of them; no day is empty.
 */
export function slotOptionsOfDay(day: string, locale: string): SlotOption[] {
	if (!z.safeParse(z.iso.date(), day).success) return [];
	const [year, month, date] = day.split('-').map(Number) as [number, number, number];
	const starts = slotStartsBetween(localMidnight(year, month - 1, date), localMidnight(year, month - 1, date + 1));
	const format = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' });
	return starts.map((start) => ({ value: start.toISOString(), label: format.format(start) }));
}
