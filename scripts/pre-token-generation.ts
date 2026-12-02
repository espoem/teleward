// Cognito pre-token-generation trigger. It alone decides which SMART on FHIR scopes a token carries, so a
// crafted authorize request cannot widen them. Written as erasable TypeScript: the bootstrap strips the types
// and deploys this file with scopes.ts as the Lambda, and the unit tests import it directly.
import {
	DEFAULT_RESOURCE_SERVER,
	normalizeScope,
	ROLE_SCOPES,
	ROLES,
	SMART_SCOPES,
} from '../packages/domain/src/identity/scopes.ts';

export interface PreTokenGenerationEvent {
	version?: string;
	request: {
		scopes?: string[];
		userAttributes?: Record<string, string>;
		groupConfiguration?: { groupsToOverride?: string[] | null };
	};
	response: Record<string, unknown>;
}

/** SMART scopes granted to a user. Exactly one role group grants its scopes; none or several grant nothing. */
function granted(groups: readonly string[]): readonly string[] {
	const roles = ROLES.filter((role) => groups.includes(role));
	return roles.length === 1 ? ROLE_SCOPES[roles[0]!] : [];
}

// No claim names a Patient. The api maps the token's `sub` to a Patient in its own table, because every user
// attribute or claim that originates in the pool could be influenced by the user. See docs/adr/0011.

export async function handler(event: PreTokenGenerationEvent): Promise<PreTokenGenerationEvent> {
	const requested = event.request.scopes ?? [];
	const allowed = granted(event.request.groupConfiguration?.groupsToOverride ?? []);
	// A requested scope survives only if it is a known OpenID Connect scope, or a SMART scope the role grants.
	// Unknown, malformed and foreign-prefixed scopes are suppressed.
	const kept = requested.filter((scope) => {
		const name = normalizeScope(scope, DEFAULT_RESOURCE_SERVER);
		if (name === undefined) return false;
		return !(SMART_SCOPES as readonly string[]).includes(name) || allowed.includes(name);
	});

	if (event.version === '2') {
		// Real Cognito (V2 event): remove everything not kept from the access token. The scopes that stay keep
		// their resource server prefix; the api strips it with the same normalizeScope.
		const suppressed = requested.filter((scope) => !kept.includes(scope));
		event.response = {
			claimsAndScopeOverrideDetails: {
				accessTokenGeneration: {
					scopesToSuppress: suppressed,
				},
			},
		};
	} else {
		// floci (V1 event): replace the scope claim with the kept scopes in their bare form.
		const scope = kept.map((name) => normalizeScope(name, DEFAULT_RESOURCE_SERVER)).join(' ');
		event.response = { claimsOverrideDetails: { claimsToAddOrOverride: { scope } } };
	}
	return event;
}
