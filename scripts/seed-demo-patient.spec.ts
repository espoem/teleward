import { assertLocalDatabase } from './seed-demo-patient.ts';

describe('assertLocalDatabase', () => {
	it.each([
		'postgresql://u:p@localhost:5432/db',
		'postgresql://u:p@127.0.0.1:55432/db',
		'postgresql://u:p@[::1]:5432/db',
	])('accepts %s', (url) => {
		expect(() => assertLocalDatabase(url)).not.toThrow();
	});

	it.each(['postgresql://u:p@db.example.com/db', 'postgresql://u:p@localhost.evil.test/db', 'not a url', ''])(
		'refuses %j',
		(url) => {
			expect(() => assertLocalDatabase(url)).toThrow(/not a URL|not on this machine/);
		},
	);
});
