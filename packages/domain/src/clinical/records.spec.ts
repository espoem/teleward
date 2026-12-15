import { observationRecorded } from './observation-recorded.js';
import {
	isValidEncounterPeriod,
	observationValueOf,
	periodEndsBeforeStart,
	readingOf,
	type Observation,
} from './records.js';

describe('readingOf', () => {
	it.each([
		['a quantity', { value: '72', unit: '/min' }, 72],
		['an exponent', { value: '1e21', unit: '/min' }, 1e21],
		['a negative number', { value: '-3.5', unit: 'Cel' }, -3.5],
	])('reads %s', (_name, observation, reading) => {
		expect(readingOf(observation)).toBe(reading);
	});

	it.each([
		['free text', { value: 'regular', unit: null }],
		['a number without a unit', { value: '72', unit: null }],
		['text with a unit', { value: 'abc', unit: '/min' }],
		['infinity', { value: '1e999', unit: '/min' }],
		['NaN', { value: 'NaN', unit: '/min' }],
	])('does not read %s', (_name, observation) => {
		expect(readingOf(observation)).toBeUndefined();
	});
});

describe('periodEndsBeforeStart', () => {
	it.each([
		['2026-12-03T10:00:00Z', '2026-12-03T09:59:59Z', true],
		['2026-12-03T10:00:00Z', '2026-12-03T10:00:00Z', false],
		['2026-12-03T10:00:00Z', '2026-12-03T11:00:00Z', false],
		['2026-12-03T10:00:00Z', undefined, false],
		[undefined, '2026-12-03T10:00:00Z', false],
		[null, null, false],
	] as const)('start %s end %s is %s', (start, end, expected) => {
		expect(periodEndsBeforeStart(start, end)).toBe(expected);
	});

	it('compares instants, not text: an offset moves the instant', () => {
		expect(periodEndsBeforeStart('2026-12-03T10:00:00+02:00', '2026-12-03T09:00:00+00:00')).toBe(false);
		expect(periodEndsBeforeStart('2026-12-03T10:00:00+00:00', '2026-12-03T11:00:00+02:00')).toBe(true);
	});

	it('treats invalid dates as invalid periods', () => {
		expect(periodEndsBeforeStart('not-a-date', '2026-12-03T10:00:00Z')).toBe(true);
	});
});

describe('isValidEncounterPeriod & observationValueOf', () => {
	it('rejects endedAt without startedAt and finished without endedAt', () => {
		const t1 = new Date('2026-12-03T10:00:00Z');
		const t2 = new Date('2026-12-03T11:00:00Z');
		expect(isValidEncounterPeriod('in-progress', null, t2)).toBe(false);
		expect(isValidEncounterPeriod('finished', t1, null)).toBe(false);
		expect(isValidEncounterPeriod('finished', t2, t1)).toBe(false);
		expect(isValidEncounterPeriod('finished', t1, t2)).toBe(true);
	});

	it('discriminates quantity, free-text, and invalid unit/value pairs', () => {
		expect(observationValueOf({ value: '72', unit: '/min' })).toEqual({ kind: 'quantity', value: 72, unit: '/min' });
		expect(observationValueOf({ value: 'alert', unit: null })).toEqual({ kind: 'text', value: 'alert' });
		expect(observationValueOf({ value: 'abc', unit: '/min' })).toEqual({ kind: 'invalid', value: 'abc', unit: '/min' });
		expect(observationValueOf({ value: '   ', unit: '/min' })).toEqual({ kind: 'invalid', value: '   ', unit: '/min' });
		expect(observationValueOf({ value: '0x10', unit: '/min' })).toEqual({
			kind: 'invalid',
			value: '0x10',
			unit: '/min',
		});
	});
});

describe('observationRecorded', () => {
	const observation: Observation = {
		id: '0198a0f0-0000-7000-8000-000000000002',
		patientId: '0198a0f0-0000-7000-8000-000000000003',
		encounterId: null,
		code: 'Heart rate',
		value: '72',
		unit: '/min',
		status: 'final',
		effectiveAt: new Date('2026-12-03T10:00:00Z'),
		version: 1,
		createdAt: new Date('2026-12-03T10:00:00Z'),
		updatedAt: new Date('2026-12-03T10:00:00Z'),
	};

	it('carries what Monitoring needs, as text, and nothing it could change afterwards', () => {
		const event = observationRecorded(observation, () => new Date('2026-12-03T10:00:01Z'));
		observation.effectiveAt.setFullYear(2000);
		expect(event.type).toBe('clinical.observation.recorded');
		expect(event.data).toEqual({
			observationId: observation.id,
			patientId: observation.patientId,
			code: 'Heart rate',
			value: '72',
			unit: '/min',
			effectiveAt: '2026-12-03T10:00:00.000Z',
		});
		expect(Object.isFrozen(event.data)).toBe(true);
		observation.effectiveAt.setFullYear(2026);
	});
});
