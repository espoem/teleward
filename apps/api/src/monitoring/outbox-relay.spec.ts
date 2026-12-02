import { backoffDelay } from './outbox-relay.js';

describe('backoffDelay', () => {
	const backoff = { baseMs: 1000, capMs: 60_000 };

	it('doubles the ceiling per consecutive failure and draws from its upper half', () => {
		expect([1, 2, 3, 4, 5, 6, 7].map((failures) => backoffDelay(failures, backoff, () => 1))).toEqual([
			1000, 2000, 4000, 8000, 16_000, 32_000, 60_000,
		]);
		expect([1, 2, 3].map((failures) => backoffDelay(failures, backoff, () => 0))).toEqual([500, 1000, 2000]);
	});

	it('never exceeds the cap, however long the outage, and never overflows', () => {
		for (const failures of [8, 50, 1000, Number.MAX_SAFE_INTEGER]) {
			expect(backoffDelay(failures, backoff, () => 1)).toBe(60_000);
			expect(backoffDelay(failures, backoff, () => 0)).toBe(30_000);
		}
	});

	it('jitters: relays that fail together do not retry together', () => {
		const delays = new Set(Array.from({ length: 50 }, () => backoffDelay(5, backoff)));
		expect(delays.size).toBeGreaterThan(10);
		for (const delay of delays) {
			expect(delay).toBeGreaterThanOrEqual(8000);
			expect(delay).toBeLessThanOrEqual(16_000);
		}
	});

	it('gives the outage of 30 seconds and more a retry every minute at most', () => {
		let waited = 0;
		let failures = 0;
		while (waited < 30_000) waited += backoffDelay(++failures, backoff, () => 0.5);
		expect(failures).toBeLessThan(8);
	});
});
