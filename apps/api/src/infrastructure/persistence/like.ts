/** Escapes the LIKE wildcards, so a search for `50%` finds `50%` and not everything. Pair every use with `ESCAPE '\'`. */
export function escapeLike(value: string): string {
	return value.replace(/[\\%_]/g, '\\$&');
}
