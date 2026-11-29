import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createValidator } from './handler.js';

const validate = createValidator();

describe('directory consumer contract validation', () => {
	it('accepts the committed valid example events', () => {
		for (const name of ['fn-motol-minimal.json', 'vfn-praha.json']) {
			const raw = readFileSync(
				resolve(import.meta.dirname, '../../directory-consumer/examples/provider.upserted', name),
				'utf8',
			);
			expect(validate(JSON.parse(raw))).toBe(true);
		}
	});

	it('rejects an event missing the dataschema', () => {
		const raw = readFileSync(
			resolve(import.meta.dirname, '../../directory-consumer/examples/provider.upserted/fn-motol-minimal.json'),
			'utf8',
		);
		const event = JSON.parse(raw) as Record<string, unknown>;
		delete (event as Record<string, unknown>).dataschema;
		expect(validate(event)).toBe(false);
	});

	it('rejects hostile control characters in a name', () => {
		const raw = readFileSync(
			resolve(import.meta.dirname, '../../directory-consumer/examples/provider.upserted/fn-motol-minimal.json'),
			'utf8',
		);
		const event = JSON.parse(raw) as Record<string, unknown>;
		const data = event.data as Record<string, unknown>;
		const provider = data.provider as Record<string, unknown>;
		provider.name = 'bad\x01name';
		expect(validate(event)).toBe(false);
	});
});
