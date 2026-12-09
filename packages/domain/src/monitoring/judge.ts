// Monitoring: judging a stored Observation. Clinical owns what a reading is (`readingOf`); Monitoring owns what it means.
import { readingOf, type Observation } from '../clinical/records.js';
import { evaluate, type Evaluation, type Thresholds } from './thresholds.js';

/**
 * How the Thresholds judge an Observation, or `undefined` when it is no reading: free text (a `valueString`) and a
 * text that is not a finite number are never classified.
 */
export function judge(
	thresholds: Thresholds,
	observation: Pick<Observation, 'code' | 'value' | 'unit'>,
): Evaluation | undefined {
	const reading = readingOf(observation);
	return reading === undefined ? undefined : evaluate(thresholds, observation.code, reading, observation.unit);
}
