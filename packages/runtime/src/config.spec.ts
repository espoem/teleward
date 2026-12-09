import * as z from 'zod/mini';
import { intFrom, portFrom } from './config.js';

describe('portFrom', () => {
	const Env = z.object({ PORT: portFrom(3000) });

	it('defaults, and reads the text of a port', () => {
		expect(z.parse(Env, {}).PORT).toBe(3000);
		expect(z.parse(Env, { PORT: '8080' }).PORT).toBe(8080);
	});

	it.each(['0', '65536', '-1', '3000.5', 'abc', 'NaN', 'Infinity', '1e9'])('refuses %s', (PORT) => {
		expect(z.safeParse(Env, { PORT }).success).toBe(false);
	});
});

describe('intFrom', () => {
	const Env = z.object({ BOUNDED: intFrom(5, 1, 10), OPEN: intFrom(7, 0) });

	it('defaults, and reads integers inside the bounds', () => {
		expect(z.parse(Env, {})).toEqual({ BOUNDED: 5, OPEN: 7 });
		expect(z.parse(Env, { BOUNDED: '10', OPEN: '123456789' })).toEqual({ BOUNDED: 10, OPEN: 123_456_789 });
	});

	it.each([
		['BOUNDED', '0'],
		['BOUNDED', '11'],
		['BOUNDED', '1.5'],
		['OPEN', '-1'],
		['OPEN', 'Infinity'],
	])('refuses %s=%s', (key, value) => {
		expect(z.safeParse(Env, { [key]: value }).success).toBe(false);
	});
});
