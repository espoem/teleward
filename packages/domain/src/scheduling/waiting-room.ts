// The WaitingRoom of a Station is its arrived Appointments in a total order: the lower urgency number first, then
// the one that has waited longer, then the smaller id (so two arrivals in the same millisecond keep a fixed order).
// Position 1 is the head of the queue, the next patient to be called.

import type { TriageUrgency } from './triage.js';

export interface WaitingEntry {
	readonly appointmentId: string;
	readonly urgency: TriageUrgency;
	readonly arrivedAt: Date;
}

export function compareWaiting(a: WaitingEntry, b: WaitingEntry): number {
	if (a.urgency !== b.urgency) return a.urgency - b.urgency;
	const waited = a.arrivedAt.getTime() - b.arrivedAt.getTime();
	if (waited !== 0) return waited;
	return a.appointmentId < b.appointmentId ? -1 : a.appointmentId > b.appointmentId ? 1 : 0;
}

/** The queue in calling order. The input is not changed. */
export const orderWaitingRoom = <T extends WaitingEntry>(entries: readonly T[]): T[] =>
	entries.toSorted(compareWaiting);

/** The 1-based position of an Appointment in an ordered queue, or `undefined` when it is not waiting. */
export function positionOf(
	queue: readonly Pick<WaitingEntry, 'appointmentId'>[],
	appointmentId: string,
): number | undefined {
	const index = queue.findIndex((entry) => entry.appointmentId === appointmentId);
	return index === -1 ? undefined : index + 1;
}
