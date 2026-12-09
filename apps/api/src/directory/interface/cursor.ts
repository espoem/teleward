import { Buffer } from 'node:buffer';
import type { Keyset } from '@teleward/domain';
import * as z from 'zod/mini';

// The opaque continuation token of the Directory: the (name, id) position after the last item of a page.

const CursorPayload = z.tuple([z.string().check(z.maxLength(1000)), z.uuid()]);

export const encodeCursor = (position: Keyset): string =>
	Buffer.from(JSON.stringify([position.name, position.id])).toString('base64url');

/** The position a cursor names, or `null` for one this api did not issue. */
export function decodeCursor(token: string): Keyset | null {
	try {
		const parsed = z.safeParse(CursorPayload, JSON.parse(Buffer.from(token, 'base64url').toString('utf8')));
		return parsed.success ? { name: parsed.data[0], id: parsed.data[1] } : null;
	} catch {
		return null;
	}
}
