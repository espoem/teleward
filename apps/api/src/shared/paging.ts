import * as z from 'zod/mini';

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

const CURSOR_PREFIX = 'k1:';
const CursorKey = z.uuid();

/**
 * An opaque keyset cursor: the id of the last row of the page. Rows are ordered by id descending (ids are
 * uuidv7, so that is newest first) and the next page is `id < cursor`, so a page costs one index range scan
 * however deep the client pages.
 */
export const encodeCursor = (id: string): string => Buffer.from(`${CURSOR_PREFIX}${id}`, 'utf8').toString('base64url');

/** The id inside a cursor, or `undefined` for anything this api did not issue (tampered, truncated, re-encoded). */
export function decodeCursor(cursor: string): string | undefined {
	const text = Buffer.from(cursor, 'base64url').toString('utf8');
	// Round trip: Buffer ignores stray characters and padding, a canonical cursor survives encode(decode(x)).
	if (Buffer.from(text, 'utf8').toString('base64url') !== cursor || !text.startsWith(CURSOR_PREFIX)) return undefined;
	const id = CursorKey.safeParse(text.slice(CURSOR_PREFIX.length));
	return id.success ? id.data.toLowerCase() : undefined;
}

export const PageSize = z.int().check(z.minimum(1), z.maximum(MAX_PAGE_SIZE));

export interface PageRequest {
	/** Rows per page, 1 to 100. */
	size: number;
	/** The id the page continues after, from a cursor. */
	after?: string;
}

export interface Page<Row extends { id: string }> {
	rows: Row[];
	hasNextPage: boolean;
	/** Cursor of the last row, to ask for the next page. */
	endCursor: string | undefined;
}

/** Turns the `size + 1` rows a store returned into a page: the extra row only proves there is a next page. */
export function toPage<Row extends { id: string }>(fetched: Row[], size: number): Page<Row> {
	const rows = fetched.slice(0, size);
	return {
		rows,
		hasNextPage: fetched.length > size,
		endCursor: rows.length > 0 ? encodeCursor(rows[rows.length - 1]!.id) : undefined,
	};
}
