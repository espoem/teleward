// Identity: roles and the SMART on FHIR scopes they grant. Pure and dependency-free, because the Cognito
// pre-token-generation Lambda ships this file next to its handler and the api imports it from the package.

export const ROLES = ['doctor', 'nurse', 'patient'] as const;
export type Role = (typeof ROLES)[number];

export const SMART_SCOPES = [
	'patient/*.read',
	'patient/Appointment.*',
	'user/*.read',
	'user/*.write',
	'user/Appointment.*',
	'launch',
	'fhirUser',
] as const;

export type SmartScope = (typeof SMART_SCOPES)[number];

/** OpenID Connect scopes that may pass through unchanged. Every other non-SMART scope is dropped. */
const OIDC_SCOPES = ['openid', 'email', 'profile'] as const;

// Clinicians read and write across patients (user/*); a patient only reads their own record (patient/*), so no
// role but a clinician holds a write scope. The one exception is Scheduling: a patient books and manages their own
// Appointments with `patient/Appointment.*`, a clinician works the Appointments of their Station with
// `user/Appointment.*`.
export const ROLE_SCOPES: Record<Role, readonly SmartScope[]> = {
	doctor: ['user/*.read', 'user/*.write', 'user/Appointment.*', 'launch', 'fhirUser'],
	nurse: ['user/*.read', 'user/*.write', 'user/Appointment.*', 'launch', 'fhirUser'],
	patient: ['patient/*.read', 'patient/Appointment.*', 'launch', 'fhirUser'],
};

/** The Cognito resource server identifier. The app client requests scopes as `<identifier>/<scope>`. */
export const DEFAULT_RESOURCE_SERVER = 'teleward';

const KNOWN: readonly string[] = [...SMART_SCOPES, ...OIDC_SCOPES];

/**
 * The name Cognito stores for a SMART scope under the resource server. Real Cognito rejects `/` in a scope name (the
 * API pattern is `[\x21\x23-\x2E\x30-\x5B\x5D-\x7E]+`), so `user/*.read` becomes `user.*.read` and a token carries
 * `teleward/user.*.read`. floci accepts both forms.
 */
export const cognitoScopeName = (scope: string): string => scope.replaceAll('/', '.');

/** The scope an app client requests: the resource server prefix, then the Cognito form of the SMART name. */
export const requestableScope = (scope: string, resourceServer: string): string =>
	`${resourceServer}/${cognitoScopeName(scope)}`;

const FROM_COGNITO_NAME = new Map(SMART_SCOPES.map((scope) => [cognitoScopeName(scope), scope]));

/**
 * The canonical name of one scope: the resource server prefix is stripped, then the name must match a known
 * scope exactly, in the SMART form or (after a prefix only) the Cognito form. Anything else (a foreign prefix, stray
 * whitespace, another case, an unknown name) is `undefined`, never repaired.
 */
export function normalizeScope(scope: string, resourceServer: string): string | undefined {
	const prefix = `${resourceServer}/`;
	if (!scope.startsWith(prefix)) return KNOWN.includes(scope) ? scope : undefined;
	const name = scope.slice(prefix.length);
	return KNOWN.includes(name) ? name : FROM_COGNITO_NAME.get(name);
}

/** The canonical scopes in a space-delimited `scope` claim. Unknown or malformed entries are dropped. */
export function scopesOfClaim(claim: string, resourceServer: string): Set<string> {
	const names = claim.split(' ').map((scope) => normalizeScope(scope, resourceServer));
	return new Set(names.filter((name) => name !== undefined));
}

/**
 * The Patient record of the local demo patient (`patient@teleward.local`). `pnpm scheduling:seed` creates the record
 * and links the login's `sub` to it in the api's `identity_patient_links` table. A fixed value, local only: a real
 * deployment links each login to its own Patient when the patient registers.
 */
export const DEMO_PATIENT_ID = '0192e5a0-7a00-7000-8000-000000000001';
