import { decodeCursor, encodeCursor, toPage } from './paging.js';

const id = '019d0000-0000-7000-8000-000000000001';

describe('keyset cursors', () => {
	it('round-trips an id and is opaque', () => {
		const cursor = encodeCursor(id);
		expect(cursor).not.toContain(id);
		expect(decodeCursor(cursor)).toBe(id);
	});

	it.each([
		['not base64url', '!!!'],
		['empty', ''],
		['an id without the version prefix', Buffer.from(id).toString('base64url')],
		['another prefix', Buffer.from(`k2:${id}`).toString('base64url')],
		['a non-uuid key', Buffer.from('k1:42').toString('base64url')],
		['an SQL fragment', Buffer.from("k1:' OR 1=1 --").toString('base64url')],
		['a trailing newline in the key', Buffer.from(`k1:${id}\n`).toString('base64url')],
		['padding appended', `${encodeCursor(id)}==`],
		['a stray character', `${encodeCursor(id)}.`],
		['the right bytes in standard base64', Buffer.from(`k1:${id}~~~`).toString('base64')],
		['a nul byte', Buffer.from(`k1:${id.slice(0, 35)}\u0000`).toString('base64url')],
	])('rejects %s', (_name, cursor) => {
		expect(decodeCursor(cursor)).toBeUndefined();
	});

	it('decodes 50,000 hostile characters in linear time', () => {
		const started = performance.now();
		decodeCursor('A'.repeat(50_000));
		expect(performance.now() - started).toBeLessThan(200);
	});
});

describe('toPage', () => {
	const rows = ['a', 'b', 'c'].map((letter, index) => ({ id: `019d0000-0000-7000-8000-00000000000${index}`, letter }));

	it('uses the extra fetched row only as proof of a next page', () => {
		const page = toPage(rows, 2);
		expect(page.rows.map((row) => row.letter)).toEqual(['a', 'b']);
		expect(page.hasNextPage).toBe(true);
		expect(decodeCursor(page.endCursor!)).toBe(rows[1]!.id);
	});

	it('reports the last page and an empty page', () => {
		expect(toPage(rows, 3)).toMatchObject({ hasNextPage: false });
		expect(toPage([], 3)).toEqual({ rows: [], hasNextPage: false, endCursor: undefined });
	});
});
