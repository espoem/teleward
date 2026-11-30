import { type Severity } from '@teleward/monitoring-protocol';
import * as z from 'zod/mini';

export type AlertSeverity = Exclude<Severity, 'normal'>;

const Limit = z.number().check(z.gte(-1000), z.lte(10_000));

/**
 * The bounds of one vital sign. Each side is optional (SpO2 has no upper bound), and the bounds must nest:
 * critical low < warning low < warning high < critical high, so no reading is both warning and critical.
 */
export const ThresholdSchema = z
	.strictObject({
		/** The Observation `code.text`, compared after trimming and lower-casing. */
		code: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)),
		criticalLow: z.optional(Limit),
		warningLow: z.optional(Limit),
		warningHigh: z.optional(Limit),
		criticalHigh: z.optional(Limit),
	})
	.check(
		z.refine(
			(t) => {
				const present = [t.criticalLow, t.warningLow, t.warningHigh, t.criticalHigh].filter((v) => v !== undefined);
				return present.length > 0 && present.every((value, index) => index === 0 || value > present[index - 1]!);
			},
			{ error: 'bounds must be given and strictly increase: criticalLow, warningLow, warningHigh, criticalHigh' },
		),
	);
export type Threshold = z.output<typeof ThresholdSchema>;

export const ThresholdsSchema = z.array(ThresholdSchema).check(
	z.minLength(1),
	z.maxLength(50),
	z.refine((all) => new Set(all.map((t) => codeKey(t.code))).size === all.length, {
		error: 'each vital code may appear once',
	}),
);
export type Thresholds = z.output<typeof ThresholdsSchema>;

/** Thresholds are matched on the trimmed, lower-cased code text, so `Heart rate` and `heart rate ` agree. */
export const codeKey = (code: string): string => code.trim().toLowerCase();

/** Adult bedside defaults. They are configuration, not clinical advice; a Station overrides them with `MONITORING_THRESHOLDS`. */
export const DEFAULT_THRESHOLDS: Thresholds = z.parse(ThresholdsSchema, [
	{ code: 'Heart rate', criticalLow: 40, warningLow: 50, warningHigh: 110, criticalHigh: 130 },
	{ code: 'SpO2', criticalLow: 88, warningLow: 92 },
	{ code: 'Respiratory rate', criticalLow: 6, warningLow: 8, warningHigh: 24, criticalHigh: 30 },
	{ code: 'Systolic blood pressure', criticalLow: 80, warningLow: 90, warningHigh: 160, criticalHigh: 180 },
	{ code: 'Body temperature', criticalLow: 35, warningLow: 36, warningHigh: 38, criticalHigh: 39 },
]);

/** A stored Observation value that is a plain decimal number. Hex, exponents, blanks and signs other than `-` are not readings. */
const ReadingText = z.string().check(z.regex(/^-?\d{1,7}(\.\d{1,4})?$/));

/** The number in a stored Observation value, or `undefined` when the value is free text and no reading. */
export function readingOf(value: string): number | undefined {
	return ReadingText.safeParse(value).success ? Number(value) : undefined;
}

/** `undefined` when no threshold covers the vital (nothing to compare), otherwise the severity of the reading. */
export function classify(thresholds: Thresholds, code: string, reading: number): Severity | undefined {
	const key = codeKey(code);
	const threshold = thresholds.find((t) => codeKey(t.code) === key);
	if (!threshold) return undefined;
	const { criticalLow, warningLow, warningHigh, criticalHigh } = threshold;
	if ((criticalLow !== undefined && reading < criticalLow) || (criticalHigh !== undefined && reading > criticalHigh)) {
		return 'critical';
	}
	if ((warningLow !== undefined && reading < warningLow) || (warningHigh !== undefined && reading > warningHigh)) {
		return 'warning';
	}
	return 'normal';
}

/** `MONITORING_THRESHOLDS` is a JSON array of thresholds. Unset means the defaults; anything malformed throws at start-up. */
export function thresholdsFromEnv(env: NodeJS.ProcessEnv = process.env): Thresholds {
	const raw = env['MONITORING_THRESHOLDS'];
	if (raw === undefined || raw === '') return DEFAULT_THRESHOLDS;
	return z.parse(ThresholdsSchema, JSON.parse(raw));
}
