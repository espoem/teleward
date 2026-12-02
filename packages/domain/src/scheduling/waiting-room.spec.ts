import { DEFAULT_TRIAGE_URGENCY, isTriageUrgency } from './triage.js';
import { compareWaiting, orderWaitingRoom, positionOf, type WaitingEntry } from './waiting-room.js';

const entry = (appointmentId: string, urgency: number, arrivedAt: string): WaitingEntry => ({
	appointmentId,
	urgency,
	arrivedAt: new Date(arrivedAt),
});

describe('the WaitingRoom order', () => {
	it('puts the more urgent patient first, however long the others waited', () => {
		const queue = orderWaitingRoom([
			entry('routine-early', 3, '2026-12-03T08:00:00Z'),
			entry('urgent-late', 1, '2026-12-03T09:00:00Z'),
			entry('low-earliest', 5, '2026-12-03T07:00:00Z'),
		]);
		expect(queue.map((e) => e.appointmentId)).toEqual(['urgent-late', 'routine-early', 'low-earliest']);
	});

	it('orders equal urgency by wait time, the longest wait first', () => {
		const queue = orderWaitingRoom([
			entry('b', 3, '2026-12-03T08:10:00Z'),
			entry('a', 3, '2026-12-03T08:00:00Z'),
			entry('c', 3, '2026-12-03T08:20:00Z'),
		]);
		expect(queue.map((e) => e.appointmentId)).toEqual(['a', 'b', 'c']);
	});

	it('breaks a tie by id, so the order is total and stable', () => {
		const same = '2026-12-03T08:00:00.000Z';
		expect(compareWaiting(entry('a', 3, same), entry('b', 3, same))).toBeLessThan(0);
		expect(compareWaiting(entry('b', 3, same), entry('a', 3, same))).toBeGreaterThan(0);
		expect(compareWaiting(entry('a', 3, same), entry('a', 3, same))).toBe(0);
	});

	it('does not change its input', () => {
		const input = [entry('b', 3, '2026-12-03T08:10:00Z'), entry('a', 1, '2026-12-03T08:20:00Z')];
		orderWaitingRoom(input);
		expect(input.map((e) => e.appointmentId)).toEqual(['b', 'a']);
	});

	it('gives the 1-based position of a waiting patient and none for anyone else', () => {
		const queue = orderWaitingRoom([entry('a', 1, '2026-12-03T08:00:00Z'), entry('b', 3, '2026-12-03T07:00:00Z')]);
		expect(positionOf(queue, 'a')).toBe(1);
		expect(positionOf(queue, 'b')).toBe(2);
		expect(positionOf(queue, 'missing')).toBeUndefined();
		expect(positionOf([], 'a')).toBeUndefined();
	});
});

describe('triage urgency', () => {
	it('defaults to routine (3) until the AI triage assigns one', () => {
		expect(DEFAULT_TRIAGE_URGENCY).toBe(3);
	});

	it.each([
		[1, true],
		[5, true],
		[0, false],
		[6, false],
		[2.5, false],
		[Number.NaN, false],
		['3', false],
		[null, false],
	])('accepts only the integers 1 to 5: %s is %s', (value, valid) => {
		expect(isTriageUrgency(value)).toBe(valid);
	});
});
