import { Traceparent } from './protocol.js';

const good = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';

describe('Traceparent', () => {
	it('accepts the W3C example and a future version with four fields', () => {
		expect(Traceparent.safeParse(good).success).toBe(true);
		expect(Traceparent.safeParse(good.replace(/^00/, '01')).success).toBe(true);
	});

	it.each([
		['an empty string', ''],
		['uppercase hex', good.toUpperCase()],
		['a trailing newline', `${good}\n`],
		['a leading space', ` ${good}`],
		['a NUL byte', `${good}\u0000`],
		['a C1 control', `${good}\u0085`],
		['version ff', good.replace(/^00/, 'ff')],
		['an all-zero trace id', `00-${'0'.repeat(32)}-b7ad6b7169203331-01`],
		['an all-zero parent id', `00-0af7651916cd43dd8448eb211c80319c-${'0'.repeat(16)}-01`],
		['a short trace id', '00-0af7651916cd43dd8448eb211c80319-b7ad6b7169203331-01'],
		['a long parent id', '00-0af7651916cd43dd8448eb211c80319c-b7ad6b71692033311-01'],
		['a fifth field', `${good}-extra`],
		['non-hex flags', good.replace(/01$/, 'zz')],
		['tracestate text', 'vendor=value'],
		['a non-string', 42],
	])('refuses %s', (_name, value) => {
		expect(Traceparent.safeParse(value).success).toBe(false);
	});

	it('refuses 50k characters of hostile input in under 200 ms', () => {
		for (const hostile of [`${good}${'-'.repeat(50_000)}`, '0'.repeat(50_000), `00-${'a'.repeat(50_000)}`]) {
			const started = performance.now();
			expect(Traceparent.safeParse(hostile).success).toBe(false);
			expect(performance.now() - started).toBeLessThan(200);
		}
	});
});
