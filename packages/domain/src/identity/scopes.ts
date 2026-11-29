// Identity: roles and the SMART on FHIR scopes they grant. Pure and dependency-free, because the Cognito
// pre-token-generation Lambda ships this file next to its handler and the api imports it from the package.

export const ROLES = ['doctor', 'nurse', 'patient'] as const;
export type Role = (typeof ROLES)[number];

export const SMART_SCOPES = ['patient/*.read', 'user/*.read', 'launch', 'fhirUser'] as const;

/** OpenID Connect scopes that may pass through unchanged. Every other non-SMART scope is dropped. */
export const OIDC_SCOPES = ['openid', 'email', 'profile'] as const;

// Clinicians read across patients (user/*); a patient reads only their own record (patient/*).
export const ROLE_SCOPES: Record<Role, readonly string[]> = {
	doctor: ['user/*.read', 'launch', 'fhirUser'],
	nurse: ['user/*.read', 'launch', 'fhirUser'],
	patient: ['patient/*.read', 'launch', 'fhirUser'],
};

/** The Cognito resource server identifier. The app client requests scopes as `<identifier>/<scope>`. */
export const DEFAULT_RESOURCE_SERVER = 'teleward';

const KNOWN: readonly string[] = [...SMART_SCOPES, ...OIDC_SCOPES];

/**
 * The canonical name of one scope: the resource server prefix is stripped, then the name must match a known
 * scope exactly. Anything else (a foreign prefix, stray whitespace, another case, an unknown name) is
 * `undefined`, never repaired.
 */
export function normalizeScope(scope: string, resourceServer: string): string | undefined {
	const prefix = `${resourceServer}/`;
	const name = scope.startsWith(prefix) ? scope.slice(prefix.length) : scope;
	return KNOWN.includes(name) ? name : undefined;
}

/** The canonical scopes in a space-delimited `scope` claim. Unknown or malformed entries are dropped. */
export function scopesOfClaim(claim: string, resourceServer: string): Set<string> {
	const names = claim.split(' ').map((scope) => normalizeScope(scope, resourceServer));
	return new Set(names.filter((name) => name !== undefined));
}
