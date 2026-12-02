import { bookingWindowViolation, isSlotStart, MAX_BOOKING_DAYS, SLOT_MINUTES, slotEnd } from './slot.js';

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
});
