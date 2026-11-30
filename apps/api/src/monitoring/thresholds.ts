import * as z from 'zod/mini';

export const SeveritySchema = z.enum(['normal', 'warning', 'critical']);
export type Severity = z.infer<typeof SeveritySchema>;

export const ThresholdSchema = z.object({
	vital: z.string().check(z.minLength(1), z.maxLength(64)),
	warningLow: z.optional(z.number()),
	warningHigh: z.optional(z.number()),
	criticalLow: z.optional(z.number()),
	criticalHigh: z.optional(z.number()),
});
export type Threshold = z.infer<typeof ThresholdSchema>;

export const ThresholdsSchema = z.array(ThresholdSchema).check(z.minLength(1));
export type Thresholds = z.infer<typeof ThresholdsSchema>;

export const DEFAULT_THRESHOLDS: Thresholds = [
	{ vital: 'heartRate', warningLow: 50, warningHigh: 110, criticalLow: 40, criticalHigh: 130 },
	{ vital: 'spo2', warningLow: 92, criticalLow: 88 },
	{ vital: 'respiratoryRate', warningLow: 8, warningHigh: 24, criticalLow: 6, criticalHigh: 30 },
	{ vital: 'systolicBp', warningLow: 90, warningHigh: 160, criticalLow: 80, criticalHigh: 180 },
	{ vital: 'temperature', warningLow: 36, warningHigh: 38, criticalLow: 35, criticalHigh: 39 },
];

export function parseThresholds(input: unknown): Thresholds {
	return z.parse(ThresholdsSchema, input);
}

export function parseObservationValue(value: string): number | null {
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
}

function evaluateOne(threshold: Threshold, value: number): 'warning' | 'critical' | null {
	if (threshold.criticalLow !== undefined && value < threshold.criticalLow) return 'critical';
	if (threshold.criticalHigh !== undefined && value > threshold.criticalHigh) return 'critical';
	if (threshold.warningLow !== undefined && value < threshold.warningLow) return 'warning';
	if (threshold.warningHigh !== undefined && value > threshold.warningHigh) return 'warning';
	return null;
}

export function evaluateThreshold(...args: any[]): 'warning' | 'critical' | null {
	if (Array.isArray(args[0])) {
		const thresholds = args[0] as Thresholds;
		const vital = String(args[1]);
		const value = Number(args[2]);
		const threshold = thresholds.find((t) => t.vital === vital);
		if (!threshold) return null;
		return evaluateOne(threshold, value);
	}
	const value = Number(args[0]);
	const threshold = args[1] as Threshold;
	if (!threshold) return null;
	return evaluateOne(threshold, value);
}
