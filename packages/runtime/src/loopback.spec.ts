import { isLoopbackHost } from './loopback.js';

describe('isLoopbackHost', () => {
	it.each(['localhost', '127.0.0.1', '::1', '[::1]'])('accepts %s', (host) => {
		expect(isLoopbackHost(host)).toBe(true);
	});

	it.each([
		'',
		'LOCALHOST',
		'localhost.evil.example',
		'evil.example',
		'127.0.0.2',
		'0.0.0.0',
		'[::1',
		'::1]',
		'[[::1]]',
		'localhost\n',
		'prod-db.internal',
	])('refuses %j', (host) => {
		expect(isLoopbackHost(host)).toBe(false);
	});

	it('answers 50k characters of hostile input in under 200 ms', () => {
		const started = performance.now();
		expect(isLoopbackHost(`[${'['.repeat(50_000)}`)).toBe(false);
		expect(performance.now() - started).toBeLessThan(200);
	});
});
