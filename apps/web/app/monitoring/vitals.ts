import type { Vital } from '~/shell/status-mark';

// Observation `code.text` values the api's default Thresholds cover, lower-cased, and the vital each one shows as.
const VITAL_OF_CODE: ReadonlyMap<string, Vital> = new Map([
	['heart rate', 'hr'],
	['spo2', 'spo2'],
	['systolic blood pressure', 'bp'],
	['respiratory rate', 'rr'],
	['body temperature', 'temp'],
]);

/** The vital an Observation code belongs to, or `undefined` for a code the dashboard has no tile for. */
export const vitalOf = (code: string): Vital | undefined => VITAL_OF_CODE.get(code.trim().toLowerCase());
