// Triage urgency orders the WaitingRoom: 1 is the most urgent, 5 the least. Until the AI triage assistant (ticket
// 22) assesses a patient, every Appointment carries the default, so the WaitingRoom is ordered by wait time alone.
// The same value is FHIR `Appointment.priority`.

export const TRIAGE_URGENCIES = [1, 2, 3, 4, 5] as const;
export type TriageUrgency = (typeof TRIAGE_URGENCIES)[number];

/** What every Appointment gets until ticket 22 assigns an urgency: routine. */
export const DEFAULT_TRIAGE_URGENCY: TriageUrgency = 3;

export const isTriageUrgency = (value: unknown): value is TriageUrgency =>
	typeof value === 'number' && (TRIAGE_URGENCIES as readonly number[]).includes(value);
