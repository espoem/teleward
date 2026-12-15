import {
	bookingWindowViolation,
	isSlotStart,
	MAX_BOOKING_DAYS,
	SLOT_MINUTES,
	slotEnd,
	slotStartsBetween,
} from './slot.js';

describe('a Slot', () => {
	it('is 30 minutes long', () => {
		expect(SLOT_MINUTES).toBe(30);
		expect(slotEnd(new Date('2026-12-03T09:00:00.000Z')).toISOString()).toBe('2026-12-03T09:30:00.000Z');
	});

	it.each([
		['2026-12-03T09:00:00.000Z', true],
		['2026-12-03T09:30:00.000Z', true],
		['2026-12-03T09:15:00.000Z', false],
		['2026-12-03T09:00:01.000Z', false],
		['2026-12-03T09:00:00.001Z', false],
		['2026-12-03T09:29:59.999Z', false],
	])('starts on a half hour: %s is %s', (instant, valid) => {
		expect(isSlotStart(new Date(instant))).toBe(valid);
	});

	it('is never an invalid date', () => {
		expect(isSlotStart(new Date('nonsense'))).toBe(false);
	});
});

describe('the booking window', () => {
	const now = new Date('2026-12-03T09:10:00.000Z');
	const at = (ms: number) => new Date(now.getTime() + ms);

	it('refuses a Slot that starts now or earlier', () => {
		expect(bookingWindowViolation(now, now)).toBe('in-the-past');
		expect(bookingWindowViolation(at(-1), now)).toBe('in-the-past');
	});

	it('accepts the next instant and the last instant of the window', () => {
		expect(bookingWindowViolation(at(1), now)).toBeUndefined();
		expect(bookingWindowViolation(at(MAX_BOOKING_DAYS * 86_400_000), now)).toBeUndefined();
	});

	it('refuses a Slot beyond the window', () => {
		expect(bookingWindowViolation(at(MAX_BOOKING_DAYS * 86_400_000 + 1), now)).toBe('too-far-ahead');
	});

	it('refuses an invalid Date instead of silently allowing it', () => {
		expect(bookingWindowViolation(new Date('invalid'), now)).toBe('invalid-date');
		expect(bookingWindowViolation(at(1), new Date('invalid'))).toBe('invalid-date');
	});
});

describe('the Slot starts of a range', () => {
	it('lists every half hour of UTC in the range, first included and last excluded', () => {
		const starts = slotStartsBetween(new Date('2026-12-03T09:10:00.000Z'), new Date('2026-12-03T10:30:00.000Z'));
		expect(starts.map((start) => start.toISOString())).toEqual([
			'2026-12-03T09:30:00.000Z',
			'2026-12-03T10:00:00.000Z',
		]);
		expect(slotStartsBetween(new Date('2026-12-03T09:00:00.000Z'), new Date('2026-12-03T09:30:00.000Z'))).toHaveLength(
			1,
		);
	});

	it('lists only instants isSlotStart accepts, whole days or not', () => {
		const from = new Date('2026-12-03T18:15:00.000Z');
		const starts = slotStartsBetween(from, new Date(from.getTime() + 86_400_000));
		expect(starts).toHaveLength(48);
		expect(starts.every(isSlotStart)).toBe(true);
	});

	it.each([[Number.NaN], [Number.POSITIVE_INFINITY]])('lists nothing for a range with %s', (bad) => {
		expect(slotStartsBetween(new Date(bad), new Date('2026-12-03T10:00:00.000Z'))).toEqual([]);
		expect(slotStartsBetween(new Date('2026-12-03T10:00:00.000Z'), new Date(bad))).toEqual([]);
	});

	it('lists nothing when the range is empty or reversed', () => {
		const at = new Date('2026-12-03T09:00:00.000Z');
		expect(slotStartsBetween(at, at)).toEqual([]);
		expect(slotStartsBetween(new Date(at.getTime() + 1), at)).toEqual([]);
	});
});
