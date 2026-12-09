// Clinical: who may see which records, and which version of a record an update may replace.

/** What a caller may see: every record, or only the records of one Patient. */
export type Compartment = { readonly kind: 'all' } | { readonly kind: 'patient'; readonly patientId: string };

export const ALL_RECORDS: Compartment = Object.freeze({ kind: 'all' });

/**
 * `user/*.read` reads everything. `patient/*.read` reads only the Patient the api linked to the token (`patientId`), and
 * nothing when there is no link. Anything else has no compartment and the caller answers 403: access fails closed.
 */
export function compartmentOf(token: {
	readonly scopes: ReadonlySet<string>;
	readonly patientId?: string | undefined;
}): Compartment | undefined {
	if (token.scopes.has('user/*.read')) return ALL_RECORDS;
	if (token.scopes.has('patient/*.read') && token.patientId) {
		return Object.freeze({ kind: 'patient', patientId: token.patientId });
	}
	return undefined;
}

/** Whether a record of `patientId` lies inside the compartment. */
export const sees = (compartment: Compartment, patientId: string): boolean =>
	compartment.kind === 'all' || compartment.patientId === patientId;

/** Which versions of a record an update may replace: the versions an `If-Match` named, or any version for `*`. */
export type VersionMatch =
	| { readonly kind: 'any' }
	| { readonly kind: 'versions'; readonly versions: readonly number[] };

export const matchesVersion = (match: VersionMatch, version: number): boolean =>
	match.kind === 'any' || match.versions.includes(version);
