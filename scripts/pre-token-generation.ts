// Cognito pre-token-generation trigger. It alone decides which SMART on FHIR scopes a token carries, so a
// crafted authorize request cannot widen them. Written as erasable TypeScript: the bootstrap strips the types
// and deploys this file unchanged as the Lambda, and the unit tests import it directly.

export const ROLES = ['doctor', 'nurse', 'patient'] as const;
export type Role = (typeof ROLES)[number];

/** Cognito resource server identifier: the app client requests scopes as `teleward/<scope>`. */
export const RESOURCE_SERVER = 'teleward';

export const SMART_SCOPES = ['patient/*.read', 'user/*.read', 'launch', 'fhirUser'] as const;

// Clinicians read across patients (user/*); a patient reads only their own record (patient/*).
export const ROLE_SCOPES: Record<Role, readonly string[]> = {
	doctor: ['user/*.read', 'launch', 'fhirUser'],
	nurse: ['user/*.read', 'launch', 'fhirUser'],
	patient: ['patient/*.read', 'launch', 'fhirUser'],
};

export interface PreTokenGenerationEvent {
	version?: string;
	request: { scopes?: string[]; groupConfiguration?: { groupsToOverride?: string[] | null } };
	response: Record<string, unknown>;
}

/** SMART scopes granted to a user. Exactly one role group grants its scopes; none or several grant nothing. */
function granted(groups: readonly string[]): readonly string[] {
	const roles = ROLES.filter((role) => groups.includes(role));
	return roles.length === 1 ? ROLE_SCOPES[roles[0]!] : [];
}

const smartName = (scope: string): string | undefined => {
	const name = scope.startsWith(`${RESOURCE_SERVER}/`) ? scope.slice(RESOURCE_SERVER.length + 1) : scope;
	return (SMART_SCOPES as readonly string[]).includes(name) ? name : undefined;
};

export async function handler(event: PreTokenGenerationEvent): Promise<PreTokenGenerationEvent> {
	const requested = event.request.scopes ?? [];
	const allowed = granted(event.request.groupConfiguration?.groupsToOverride ?? []);
	const kept = requested.filter((scope) => {
		const name = smartName(scope);
		return name === undefined || allowed.includes(name);
	});
	const suppressed = requested.filter((scope) => !kept.includes(scope));

	if (event.version === '2') {
		// Real Cognito (V2 event): remove the scopes the user's role does not grant from the access token.
		event.response = {
			claimsAndScopeOverrideDetails: { accessTokenGeneration: { scopesToSuppress: suppressed } },
		};
	} else {
		// floci (V1 event): replace the scope claim with the granted scopes, in the bare SMART form the api checks.
		const scope = kept.map((name) => smartName(name) ?? name).join(' ');
		event.response = { claimsOverrideDetails: { claimsToAddOrOverride: { scope } } };
	}
	return event;
}
