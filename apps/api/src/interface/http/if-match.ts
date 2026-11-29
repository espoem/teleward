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

// One entity-tag, with the optional whitespace (SP and HTAB only) around it: optional weak prefix, then a quoted
// run of etagc (%x21, %x23-7E, obs-text). It may hold a comma.
const ENTITY_TAG = /[ \t]*(\*|(W\/)?"([\x21\x23-\x7e\x80-\xff]*)")[ \t]*(,|$)/y;
const VERSION_TAG = /^[1-9][0-9]{0,8}$/;

export function parseIfMatch(header: string | undefined): IfMatch {
	if (header === undefined) return { kind: 'missing' };
	const versions: number[] = [];
	let any = false;
	let tags = 0;
	let position = 0;
	// Sticky regex: every pass consumes at least one tag, so the scan is linear in the header length.
	while (position < header.length || tags === 0) {
		ENTITY_TAG.lastIndex = position;
		const match = ENTITY_TAG.exec(header);
		if (!match) return { kind: 'invalid' };
		tags += 1;
		if (match[1] === '*') any = true;
		else if (match[2] === undefined && VERSION_TAG.test(match[3]!)) versions.push(Number(match[3]));
		position = ENTITY_TAG.lastIndex;
		if (match[4] === '') break;
	}
	// `*` is only valid alone.
	if (any) return tags === 1 ? { kind: 'any' } : { kind: 'invalid' };
	return { kind: 'versions', versions };
}
