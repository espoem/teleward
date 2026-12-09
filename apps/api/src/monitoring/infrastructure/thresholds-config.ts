import {
	BOUND_RANGE,
	DEFAULT_THRESHOLDS,
	hasUniqueCodes,
	MAX_THRESHOLDS,
	THRESHOLD_UNITS,
	thresholdViolation,
	type Thresholds,
} from '@teleward/domain';
import * as z from 'zod/mini';

// Parsing the Thresholds a Station overrides with `MONITORING_THRESHOLDS`. The rules themselves (nesting bounds, one
// Threshold per code) live in the domain; this schema applies them to untrusted JSON.

const Limit = z.number().check(z.gte(BOUND_RANGE.min), z.lte(BOUND_RANGE.max));

export const ThresholdSchema = z
	.strictObject({
		code: z.string().check(z.trim(), z.minLength(1), z.maxLength(200), z.regex(/^[^\p{Cc}]+$/u)),
		unit: z.enum(THRESHOLD_UNITS),
		criticalLow: z.optional(Limit),
		warningLow: z.optional(Limit),
		warningHigh: z.optional(Limit),
		criticalHigh: z.optional(Limit),
	})
	.check(
		z.refine((threshold) => thresholdViolation(threshold) === undefined, {
			error: 'bounds must be given and strictly increase: criticalLow, warningLow, warningHigh, criticalHigh',
		}),
	);

export const ThresholdsSchema = z
	.array(ThresholdSchema)
	.check(
		z.minLength(1),
		z.maxLength(MAX_THRESHOLDS),
		z.refine(hasUniqueCodes, { error: 'each vital code may appear once' }),
	);

/** `MONITORING_THRESHOLDS` is a JSON array of thresholds. Unset means the defaults; anything malformed throws at start-up. */
export function thresholdsFromEnv(env: NodeJS.ProcessEnv = process.env): Thresholds {
	const raw = env['MONITORING_THRESHOLDS'];
	if (raw === undefined || raw === '') return DEFAULT_THRESHOLDS;
	return z.parse(ThresholdsSchema, JSON.parse(raw));
}
