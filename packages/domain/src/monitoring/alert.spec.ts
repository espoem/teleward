import { acknowledge, alertAcknowledged, alertRaised, type Alert } from './alert.js';

const clock = () => new Date('2026-12-03T10:00:01Z');
const raisedAt = new Date('2026-12-03T10:00:00Z');
const open: Alert = {
	id: '0198a0f0-0000-7000-8000-000000000001',
	stationId: 'icu-1',
	severity: 'critical',
	observationId: '0198a0f0-0000-7000-8000-000000000002',
	code: 'Heart rate',
	value: '31',
	unit: '/min',
	acknowledgedBy: null,
	acknowledgedAt: null,
	createdAt: raisedAt,
};

describe('acknowledge', () => {
	it('records who acknowledged and when', () => {
		const at = new Date('2026-12-03T10:05:00Z');
		const { alert, changed } = acknowledge(open, 'nurse-1', at);
		expect(changed).toBe(true);
		expect(alert).toMatchObject({ acknowledgedBy: 'nurse-1', acknowledgedAt: at });
		expect(open.acknowledgedBy).toBeNull();
	});

	it('keeps the first acknowledger: a second one changes nothing', () => {
		const first = acknowledge(open, 'nurse-1', new Date('2026-12-03T10:05:00Z')).alert;
		const second = acknowledge(first, 'doctor-2', new Date('2026-12-03T10:06:00Z'));
		expect(second.changed).toBe(false);
		expect(second.alert).toBe(first);
		expect(second.alert.acknowledgedBy).toBe('nurse-1');
	});

	it('does not follow a later change to the date the caller passed', () => {
		const at = new Date('2026-12-03T10:05:00Z');
		const { alert } = acknowledge(open, 'nurse-1', at);
		at.setFullYear(2000);
		expect(alert.acknowledgedAt?.toISOString()).toBe('2026-12-03T10:05:00.000Z');
		expect(Object.isFrozen(alert)).toBe(true);
	});
});

describe('the Alert events', () => {
	it('raises monitoring.alert.raised with the payload the contract parses', () => {
		const event = alertRaised(open, clock);
		expect(event.type).toBe('monitoring.alert.raised');
		expect(event.occurredAt).toBe('2026-12-03T10:00:01.000Z');
		expect(event.data).toEqual({
			alertId: open.id,
			stationId: 'icu-1',
			observationId: open.observationId,
			severity: 'critical',
			code: 'Heart rate',
			value: '31',
			unit: '/min',
			createdAt: '2026-12-03T10:00:00.000Z',
		});
	});

	it('raises monitoring.alert.acknowledged, and a later change to the Alert does not reach the event', () => {
		const outcome = acknowledge(open, 'nurse-1', new Date('2026-12-03T10:05:00Z'));
		if (!outcome.changed) throw new Error('expected the Alert to change');
		const acknowledged = outcome.alert;
		const event = alertAcknowledged(acknowledged, clock);
		acknowledged.acknowledgedAt.setFullYear(2000);
		expect(event.type).toBe('monitoring.alert.acknowledged');
		expect(event.data).toEqual({
			alertId: open.id,
			stationId: 'icu-1',
			acknowledgedBy: 'nurse-1',
			acknowledgedAt: '2026-12-03T10:05:00.000Z',
		});
		expect(() => {
			(event.data as { acknowledgedBy: string }).acknowledgedBy = 'x';
		}).toThrow(TypeError);
	});
});
