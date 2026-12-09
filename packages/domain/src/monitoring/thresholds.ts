// Monitoring: Thresholds and the judgement of one reading against them. Pure: configuration parsing (JSON from the
// environment) belongs to the api's infrastructure layer, which reuses `thresholdViolation` as its schema rule.
import type { Severity } from './severity.js';

/**
 * The units a Threshold can be declared in (UCUM codes), each with the spellings a reading may carry and how to
 * convert them. Only these conversions exist; any other unit is unknown and gets no severity.
 */
const UNIT_CONVERSIONS = {
	'/min': { '/min': (v) => v, bpm: (v) => v, 'beats/min': (v) => v, 'breaths/min': (v) => v },
	'%': { '%': (v) => v },
	'mm[Hg]': { 'mm[Hg]': (v) => v, mmHg: (v) => v, kPa: (v) => v * 7.500_617 },
	Cel: { Cel: (v) => v, '°C': (v) => v, '[degF]': (v) => ((v - 32) * 5) / 9, '°F': (v) => ((v - 32) * 5) / 9 },
} as const satisfies Record<string, Record<string, (value: number) => number>>;
export type ThresholdUnit = keyof typeof UNIT_CONVERSIONS;
export const THRESHOLD_UNITS = Object.keys(UNIT_CONVERSIONS) as [ThresholdUnit, ...ThresholdUnit[]];

/** The most vitals one Station's Thresholds may cover. */
export const MAX_THRESHOLDS = 50;
/** The range every bound lies in. */
export const BOUND_RANGE = { min: -1000, max: 10_000 } as const;

/**
 * The bounds of one vital sign. Each side is optional (SpO2 has no upper bound), and the bounds must nest:
 * critical low < warning low < warning high < critical high, so no reading is both warning and critical.
 */
export interface Threshold {
	/** The Observation `code.text`, compared after trimming and lower-casing. */
	readonly code: string;
	/** The UCUM unit the bounds are written in. A reading in another unit is converted or not classified. */
	readonly unit: ThresholdUnit;
	readonly criticalLow?: number | undefined;
	readonly warningLow?: number | undefined;
	readonly warningHigh?: number | undefined;
	readonly criticalHigh?: number | undefined;
}
export type Thresholds = readonly Threshold[];

/** Why a Threshold's bounds are not usable, or `undefined` when they are. */
export function thresholdViolation(threshold: Threshold): string | undefined {
	const present = [threshold.criticalLow, threshold.warningLow, threshold.warningHigh, threshold.criticalHigh].filter(
		(value) => value !== undefined,
	);
	return present.length > 0 && present.every((value, index) => index === 0 || value > present[index - 1]!)
		? undefined
		: 'bounds must be given and strictly increase: criticalLow, warningLow, warningHigh, criticalHigh';
}

/** Thresholds are matched on the trimmed, lower-cased code text, so `Heart rate` and `heart rate ` agree. */
export const codeKey = (code: string): string => code.trim().toLowerCase();

/** Whether every vital code appears once. */
export const hasUniqueCodes = (thresholds: Thresholds): boolean =>
	new Set(thresholds.map((threshold) => codeKey(threshold.code))).size === thresholds.length;

/** Freezes Thresholds a caller built, after checking the rules every Station's set must keep. Throws on a breach. */
export function defineThresholds(thresholds: readonly Threshold[]): Thresholds {
	for (const threshold of thresholds) {
		const violation = thresholdViolation(threshold);
		if (violation) throw new RangeError(`${threshold.code}: ${violation}`);
	}
	if (!hasUniqueCodes(thresholds)) throw new RangeError('each vital code may appear once');
	return Object.freeze(thresholds.map((threshold) => Object.freeze({ ...threshold })));
}

/**
 * Adult bedside defaults. They are configuration, not clinical advice; a Station overrides them with
 * `MONITORING_THRESHOLDS`. Frozen, so no caller can change what every Station shares.
 */
export const DEFAULT_THRESHOLDS: Thresholds = defineThresholds([
	{ code: 'Heart rate', unit: '/min', criticalLow: 40, warningLow: 50, warningHigh: 110, criticalHigh: 130 },
	{ code: 'SpO2', unit: '%', criticalLow: 88, warningLow: 92 },
	{ code: 'Respiratory rate', unit: '/min', criticalLow: 6, warningLow: 8, warningHigh: 24, criticalHigh: 30 },
	{
		code: 'Systolic blood pressure',
		unit: 'mm[Hg]',
		criticalLow: 80,
		warningLow: 90,
		warningHigh: 160,
		criticalHigh: 180,
	},
	{ code: 'Body temperature', unit: 'Cel', criticalLow: 35, warningLow: 36, warningHigh: 38, criticalHigh: 39 },
]);

/** What judging one reading against the Thresholds found. */
export type Evaluation =
	| { outcome: 'classified'; severity: Severity }
	/** No Threshold covers this code: the reading is not a vital sign the Station watches. */
	| { outcome: 'no-threshold' }
	/** A Threshold covers the code but the reading's unit is not one it can convert: no severity, never a guess. */
	| { outcome: 'unknown-unit'; unit: string | null };

/**
 * Judges a reading. Bounds: a reading at or beyond a critical bound is critical (when in doubt the Alert escalates),
 * a reading beyond a warning bound is a warning, and a reading exactly on a warning bound is still normal.
 * The reading is converted into the Threshold's unit first; a unit with no explicit conversion is not classified.
 * Throws on a non-finite reading: callers validate at the boundary, so this is a bug, not an input.
 */
export function evaluate(thresholds: Thresholds, code: string, value: number, unit: string | null): Evaluation {
	if (!Number.isFinite(value)) throw new RangeError('a reading must be a finite number');
	const key = codeKey(code);
	const threshold = thresholds.find((t) => codeKey(t.code) === key);
	if (!threshold) return { outcome: 'no-threshold' };
	const conversions: Readonly<Record<string, ((value: number) => number) | undefined>> =
		UNIT_CONVERSIONS[threshold.unit];
	const convert = unit === null ? undefined : Object.hasOwn(conversions, unit) ? conversions[unit] : undefined;
	if (!convert) return { outcome: 'unknown-unit', unit };
	const reading = convert(value);
	const { criticalLow, warningLow, warningHigh, criticalHigh } = threshold;
	if (
		(criticalLow !== undefined && reading <= criticalLow) ||
		(criticalHigh !== undefined && reading >= criticalHigh)
	) {
		return { outcome: 'classified', severity: 'critical' };
	}
	if ((warningLow !== undefined && reading < warningLow) || (warningHigh !== undefined && reading > warningHigh)) {
		return { outcome: 'classified', severity: 'warning' };
	}
	return { outcome: 'classified', severity: 'normal' };
}
