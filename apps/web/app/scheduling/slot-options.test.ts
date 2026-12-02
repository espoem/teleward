import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bookAppointmentRequest } from '@teleward/scheduling-protocol';
import * as z from 'zod/mini';
import { slotOptionsOfDay } from './slot-options';

// Nepal is UTC+05:45: no local :00 or :30 is a UTC :00 or :30, so a form that asked for a local time on the hour or
// half hour could never produce a Slot the api accepts. The form lists the valid instants instead.
const originalZone = process.env['TZ'];
beforeAll(() => {
	process.env['TZ'] = 'Asia/Kathmandu';
	// Fails loudly if this runtime cannot change zones, instead of passing the test in UTC.
	if (new Date(2026, 11, 3).getTimezoneOffset() !== -345)
		throw new Error('This runtime did not switch to Asia/Kathmandu.');
});
afterAll(() => {
	if (originalZone === undefined) delete process.env['TZ'];
	else process.env['TZ'] = originalZone;
});

describe('the Slots of a local day in Asia/Kathmandu', () => {
	const now = new Date('2026-12-01T00:00:00.000Z');
	const request = bookAppointmentRequest(() => now);

	it('offers 48 Slots that read :15 and :45 on the local clock, and the api accepts every one', () => {
		const options = slotOptionsOfDay('2026-12-03', 'en');
		expect(options).toHaveLength(48);
		expect(options[0]).toEqual({ value: '2026-12-02T18:30:00.000Z', label: '12:15 AM' });
		expect(options.at(-1)?.label).toBe('11:45 PM');
		for (const option of options) {
			expect(new Date(option.value).getMinutes()).toSatisfy((minutes: number) => minutes === 15 || minutes === 45);
			expect(z.safeParse(request, { stationId: 'icu-1', start: option.value, reason: 'Chest pain' }).success).toBe(
				true,
			);
		}
	});

	it('offers none for text that is no calendar day', () => {
		for (const day of ['', '2026-02-30', '2026-13-01', 'tomorrow', '2026-12-3']) {
			expect(slotOptionsOfDay(day, 'en')).toEqual([]);
		}
	});
});
