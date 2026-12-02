import { afterEach, describe, expect, it, vi } from 'vitest';
import { acknowledgeAlert, fetchAlerts } from './alerts-client';

afterEach(() => vi.unstubAllGlobals());

const row = {
	id: '01a22b73-dd82-7b25-b92e-b9854e13d7be',
	stationId: 'icu-1',
	observationId: '01a22b73-dd7c-796d-b644-ef3f8547f037',
	severity: 'critical',
	code: 'Heart rate',
	value: '150',
	unit: '/min',
	acknowledgedBy: null,
	acknowledgedAt: null,
	createdAt: '2026-11-30T08:00:00.000Z',
};

function answer(body: unknown, status = 200) {
	vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }));
}

describe('acknowledgeAlert timeout', () => {
	it('gives up on a request that never answers', async () => {
		vi.stubGlobal(
			'fetch',
			(_url: string, init: RequestInit) =>
				new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal!.reason))),
		);
		await expect(acknowledgeAlert('', 'token', row.id, 50)).rejects.toThrow(/./);
	});
});

describe('fetchAlerts', () => {
	it('returns well-formed rows', async () => {
		answer({
			data: { alerts: [row, { ...row, acknowledgedBy: 'user-1', acknowledgedAt: row.createdAt, unit: null }] },
		});
		expect(await fetchAlerts('', 'token', 'icu-1')).toHaveLength(2);
	});

	// Checklist C: every bounded field of a row from the api gets a hostile-input table.
	it.each([
		['an empty code', { code: '' }],
		['a code over 200 characters', { code: 'c'.repeat(201) }],
		['a code with a newline', { code: 'Heart\nrate' }],
		['a code with a C0 control', { code: 'Heart\x01rate' }],
		['a code with DEL', { code: 'Heart\x7frate' }],
		['a code with a C1 control', { code: 'Heart\x85rate' }],
		['an empty value', { value: '' }],
		['a value over 32 characters', { value: '9'.repeat(33) }],
		['a value with a control character', { value: '15\x000' }],
		['an empty unit', { unit: '' }],
		['a unit over 50 characters', { unit: 'u'.repeat(51) }],
		['a unit with a newline', { unit: '/min\n' }],
		['an acknowledger with a newline', { acknowledgedBy: 'user\n1', acknowledgedAt: row.createdAt }],
		['an empty acknowledger', { acknowledgedBy: '', acknowledgedAt: row.createdAt }],
		['an acknowledger over 128 characters', { acknowledgedBy: 'a'.repeat(129), acknowledgedAt: row.createdAt }],
		['an acknowledger with a space', { acknowledgedBy: 'user 1', acknowledgedAt: row.createdAt }],
		['a severity of normal', { severity: 'normal' }],
		['an id that is no uuid', { id: 'abc' }],
		['an id with a trailing newline', { id: `${row.id}\n` }],
		['a station with upper case', { stationId: 'ICU-1' }],
		['the all-zero id', { id: '00000000-0000-0000-0000-000000000000' }],
		['the all-zero observation id', { observationId: '00000000-0000-0000-0000-000000000000' }],
		['an overlong id', { id: `${row.id}0` }],
		['an overlong station', { stationId: 'a'.repeat(65) }],
		['a creation time with a trailing newline', { createdAt: `${row.createdAt}\n` }],
		[
			'an acknowledgement time with a trailing newline',
			{ acknowledgedBy: 'user-1', acknowledgedAt: `${row.createdAt}\n` },
		],
		['an extra field', { patientName: 'Ada Lovelace' }],
		['a bad creation time', { createdAt: '2026-13-01T00:00:00Z' }],
		['a numeric value', { value: 150 }],
	])('rejects a row with %s', async (_name, change) => {
		answer({ data: { alerts: [{ ...row, ...change }] } });
		await expect(fetchAlerts('', 'token', 'icu-1')).rejects.toThrow(/./);
	});

	it.each([[401], [403], [500]])('rejects an HTTP %d answer', async (status) => {
		answer({}, status);
		await expect(fetchAlerts('', 'token', 'icu-1')).rejects.toThrow(/./);
	});

	it('rejects a GraphQL error answer that has no data', async () => {
		answer({ errors: [{ message: 'FORBIDDEN' }] });
		await expect(fetchAlerts('', 'token', 'icu-1')).rejects.toThrow(/./);
	});
});

describe('acknowledgeAlert', () => {
	it('returns the acknowledgement', async () => {
		answer({ data: { acknowledgeAlert: { id: row.id, acknowledgedBy: 'user-1', acknowledgedAt: row.createdAt } } });
		expect(await acknowledgeAlert('', 'token', row.id)).toMatchObject({ acknowledgedBy: 'user-1' });
	});

	it.each([
		['a name with a newline', 'user\n1'],
		['an empty name', ''],
		['a name over 128 characters', 'a'.repeat(129)],
	])('rejects %s', async (_name, acknowledgedBy) => {
		answer({ data: { acknowledgeAlert: { id: row.id, acknowledgedBy, acknowledgedAt: row.createdAt } } });
		await expect(acknowledgeAlert('', 'token', row.id)).rejects.toThrow(/./);
	});
});
