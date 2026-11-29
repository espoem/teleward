import { etagOf, parseIfMatch } from './if-match.js';

describe('parseIfMatch (RFC 9110 section 13.1.1)', () => {
	it('tells a missing header from every other form', () => {
		expect(parseIfMatch(undefined)).toEqual({ kind: 'missing' });
	});

	it('accepts * alone', () => {
		expect(parseIfMatch('*')).toEqual({ kind: 'any' });
		expect(parseIfMatch(' * ')).toEqual({ kind: 'any' });
	});

	it('reads one strong tag and a list of them', () => {
		expect(parseIfMatch(etagOf(3))).toEqual({ kind: 'versions', versions: [3] });
		expect(parseIfMatch('"99", "3"')).toEqual({ kind: 'versions', versions: [99, 3] });
		expect(parseIfMatch('"1","2" ,\t"3"')).toEqual({ kind: 'versions', versions: [1, 2, 3] });
	});

	it('never matches with a weak tag, which a write may not use', () => {
		expect(parseIfMatch('W/"3"')).toEqual({ kind: 'versions', versions: [] });
		expect(parseIfMatch('W/"3", "4"')).toEqual({ kind: 'versions', versions: [4] });
	});

	it('parses a comma inside a quoted tag as part of the tag', () => {
		expect(parseIfMatch('"a,b", "5"')).toEqual({ kind: 'versions', versions: [5] });
	});

	it('keeps foreign and non-version tags out of the version list', () => {
		for (const tag of ['"abc"', '"0"', '"03"', '"1234567890"', '""', '"-1"', '"1.5"', '"é"']) {
			expect(parseIfMatch(tag)).toEqual({ kind: 'versions', versions: [] });
		}
	});

	it.each([
		'',
		' ',
		'3',
		'"3',
		'3"',
		'w/"3"',
		'*, "3"',
		'"3", *',
		'**',
		'"3" "4"',
		'"3"x',
		'"3"\n',
		'"a\u0001b"',
		'"a b"',
		'"3",,',
		'W/ "3"',
	])('rejects %j as invalid', (header) => {
		expect(parseIfMatch(header)).toEqual({ kind: 'invalid' });
	});

	it('rejects a header over 1 KiB without scanning it', () => {
		expect(parseIfMatch(`"1"${' '.repeat(1022)}`)).toEqual({ kind: 'invalid' });
		expect(parseIfMatch(`"1"${' '.repeat(1021)}`)).toEqual({ kind: 'versions', versions: [1] });
	});

	it('scans 50,000 hostile characters in linear time', () => {
		for (const hostile of [' '.repeat(50_000), `"${'a,'.repeat(25_000)}`, '"3",'.repeat(12_500), 'W/'.repeat(25_000)]) {
			const started = performance.now();
			parseIfMatch(hostile);
			expect(performance.now() - started).toBeLessThan(200);
		}
	});
});
