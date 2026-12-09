// Monitoring: how far a reading is from its normal range. Alerts exist for `warning` and `critical`; `normal` is a reading.
export const SEVERITIES = ['normal', 'warning', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];

/** The severities an Alert can carry. */
export type AlertSeverity = Exclude<Severity, 'normal'>;

export const isAlertSeverity = (severity: Severity): severity is AlertSeverity => severity !== 'normal';

/** The Ward event types of a Station's log. They are also the SSE event names. */
export const WARD_EVENT_TYPES = ['observation', 'alert.raised', 'alert.acknowledged'] as const;
export type WardEventType = (typeof WARD_EVENT_TYPES)[number];
