import { describe, expect, it } from 'vitest';
import { createValidator } from './validate.js';
import { exampleEvent, withoutValue, withValue } from './fixtures.js';
import { isValidIco } from './ico.js';

const validate = createValidator();

describe('provider.upserted validation', () => {
	it.each(['fn-motol-minimal.json', 'vfn-praha.json'] as const)('accepts the committed example %s', (name) => {
		expect(validate(exampleEvent(name)).ok).toBe(true);
	});

	// Hostile-input table: each row is rejected by the schema or the consumer rules. A row in the
	// accepted table below is accepted on purpose and must never reach the database as an extra field.
	const rejected: [string, string, unknown][] = [
		['dataschema missing', 'dataschema', undefined],
		['wrong event type', 'type', 'cz.espoem.proxyloom.provider.upserted.v2'],
		['wrong specversion', 'specversion', '2.0'],
		[
			'dataschema on a branch, not a tag',
			'dataschema',
			'https://raw.githubusercontent.com/espoem/proxyloom/main/packages/contracts/schema/provider.upserted.v1.json',
		],
		['empty id', 'id', ''],
		['whitespace-only id', 'id', '   \t'],
		['id 257 characters', 'id', 'x'.repeat(257)],
		['time impossible month', 'time', '2026-99-99T99:99:99Z'],
		['time impossible day', 'time', '2026-02-30T10:00:00Z'],
		['time without an offset', 'time', '2026-11-28T12:15:00'],
		['time date only', 'time', '2026-11-28'],
		['retrieved_at impossible date', 'data.attribution.retrieved_at', '2026-13-01T00:00:00Z'],
		['natural_key trailing newline', 'data.natural_key', 'nrpzs:12345678:ABC\n'],
		['natural_key wrong source', 'data.natural_key', 'ema:12345678:ABC'],
		['version zero', 'data.version', 0],
		['version negative', 'data.version', -1],
		['version fractional', 'data.version', 1.5],
		['version above int4', 'data.version', 2_147_483_648],
		['version as string', 'data.version', '1'],
		['content_hash uppercase', 'data.content_hash', `sha256:${'A'.repeat(64)}`],
		['content_hash trailing newline', 'data.content_hash', `sha256:${'a'.repeat(64)}\n`],
		['ico all zero (checksum)', 'data.provider.ico', '00000000'],
		['ico wrong check digit', 'data.provider.ico', '00064204'],
		['ico seven digits', 'data.provider.ico', '0006420'],
		['ico nine digits', 'data.provider.ico', '000642030'],
		['ico Arabic-Indic digits', 'data.provider.ico', '٠٠٠٦٤٢٠٣'],
		['place_of_care_id trailing newline', 'data.provider.place_of_care_id', '1000099999\n'],
		['place_of_care_id 65 characters', 'data.provider.place_of_care_id', 'a'.repeat(65)],
		['name C0 control', 'data.provider.name', 'bad\x01name'],
		['name C1 control NEL', 'data.provider.name', 'bad\x85name'],
		['name DEL', 'data.provider.name', 'bad\x7fname'],
		['name whitespace-only', 'data.provider.name', '   '],
		['name empty', 'data.provider.name', ''],
		['specialties empty list', 'data.provider.specialties', []],
		['specialty control character', 'data.provider.specialties', ['a\x00b']],
		['postal_code four digits', 'data.provider.address.postal_code', '1500'],
		['postal_code trailing newline', 'data.provider.address.postal_code', '15006\n'],
		['country_code not CZ', 'data.provider.address.country_code', 'SK'],
		['website javascript scheme', 'data.provider.contacts', { website: 'javascript:alert(1)' }],
		['website ftp scheme', 'data.provider.contacts', { website: 'ftp://example.cz/' }],
		['website whitespace inside', 'data.provider.contacts', { website: 'https://exa mple.cz/' }],
		['email without a dot in the domain', 'data.provider.contacts', { email: 'a@b' }],
		['latitude out of range', 'data.provider.geo', { latitude: 91, longitude: 14 }],
		['licence not CC BY 4.0', 'data.attribution.licence', 'proprietary'],
		['acknowledgement licence altered', 'data.acknowledgement.licence', 'CC BY-NC 4.0'],
		['acknowledgement notice_url elsewhere', 'data.acknowledgement.notice_url', 'https://evil.example/'],
		['acknowledgement credited to someone else', 'data.acknowledgement.credited_to', 'Someone'],
		['acknowledgement without credited_to', 'data.acknowledgement.credited_to', undefined],
	];

	it.each(rejected)('rejects %s', (_label, path, value) => {
		const event = value === undefined ? withoutValue(path) : withValue(path, value);
		expect(validate(event).ok).toBe(false);
	});

	it.each([null, 'text', 42, [], {}])('rejects a non-event JSON value %j', (candidate) => {
		expect(validate(candidate).ok).toBe(false);
	});

	it('accepts an unknown field (tolerant reader, ADR 0002) so the upsert must ignore it', () => {
		expect(validate(withValue('data.provider.surprise', 'x')).ok).toBe(true);
	});

	it('accepts markup in a name: it is data, and the page escapes it when rendering JSON-LD', () => {
		expect(validate(withValue('data.provider.name', 'X</script><script>alert(1)</script>')).ok).toBe(true);
	});
});

describe('IČO checksum', () => {
	it.each(['00064203', '27074358', '25596641'])('accepts the real IČO %s', (ico) => {
		expect(isValidIco(ico)).toBe(true);
	});
	it.each(['00000000', '12345678', '', '1234567', '123456789', 'abcdefgh'])('rejects %j', (ico) => {
		expect(isValidIco(ico)).toBe(false);
	});
});

describe('timing', () => {
	it('validates a 50 000 character name quickly (no catastrophic pattern)', () => {
		const event = withValue('data.provider.name', 'a'.repeat(50_000));
		const started = performance.now();
		validate(event);
		expect(performance.now() - started).toBeLessThan(200);
	});
});
