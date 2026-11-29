// RFC 9110 section 13.1.1: If-Match is `*` or a comma-separated list of entity-tags. A write needs the strong
// comparison, so a weak tag (`W/"3"`) is syntactically fine and never matches.

/** A resource has a strong ETag `"<version>"`. */
export const etagOf = (version: number): string => `"${version}"`;

export type IfMatch =
	| { readonly kind: 'missing' }
	| { readonly kind: 'invalid' }
	| { readonly kind: 'any' }
	/** The versions named by strong tags. Empty when the list held only weak or foreign tags: it matches nothing. */
	| { readonly kind: 'versions'; readonly versions: readonly number[] };

const VERSION_TAG = /^[1-9][0-9]{0,8}$/;
/** A header longer than this is not a list of version tags this api issued (one tag is a few bytes). */
export const MAX_IF_MATCH_LENGTH = 1024;

const isWhitespace = (char: string | undefined) => char === ' ' || char === '\t';
/** etagc: %x21, %x23-7E and obs-text (%x80-FF). The closing quote (%x22) and controls are not. */
const isEtagChar = (code: number) => code === 0x21 || (code >= 0x23 && code <= 0x7e) || (code >= 0x80 && code <= 0xff);

export function parseIfMatch(header: string | undefined): IfMatch {
	if (header === undefined) return { kind: 'missing' };
	if (header.length > MAX_IF_MATCH_LENGTH) return { kind: 'invalid' };
	const versions: number[] = [];
	let any = false;
	let tags = 0;
	let position = 0;
	// A single left-to-right scan: every step consumes at least one character and never backtracks.
	for (;;) {
		while (isWhitespace(header[position])) position++;
		if (header[position] === '*') {
			any = true;
			position++;
		} else {
			const weak = header.startsWith('W/', position);
			if (weak) position += 2;
			if (header[position] !== '"') return { kind: 'invalid' };
			const start = ++position;
			while (position < header.length && isEtagChar(header.charCodeAt(position))) position++;
			if (header[position] !== '"') return { kind: 'invalid' };
			const tag = header.slice(start, position++);
			if (!weak && VERSION_TAG.test(tag)) versions.push(Number(tag));
		}
		tags++;
		while (isWhitespace(header[position])) position++;
		if (position >= header.length) break;
		if (header[position] !== ',') return { kind: 'invalid' };
		// A trailing comma after the last tag ends the list (empty list elements are allowed, RFC 9110 section 5.6.1.2).
		if (++position >= header.length) break;
	}
	// `*` is only valid alone.
	if (any) return tags === 1 ? { kind: 'any' } : { kind: 'invalid' };
	return { kind: 'versions', versions };
}
