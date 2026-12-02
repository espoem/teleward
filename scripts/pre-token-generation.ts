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

/** The Cognito custom attribute that links a patient's login to their Patient record. */
export const PATIENT_ATTRIBUTE = 'custom:patient_id';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The SMART `patient` launch-context claim: the Patient a `patient/*` token is limited to. Only a user whose single
 * role is `patient` gets it, and only when the attribute holds a lower-case UUID. The api validates it again.
 */
function patientClaim(event: PreTokenGenerationEvent): Record<string, string> {
	const groups = event.request.groupConfiguration?.groupsToOverride ?? [];
	const roles = ROLES.filter((role) => groups.includes(role));
	const id = event.request.userAttributes?.[PATIENT_ATTRIBUTE];
	return roles.length === 1 && roles[0] === 'patient' && id !== undefined && UUID.test(id) ? { patient: id } : {};
}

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
		const claims = patientClaim(event);
		event.response = {
			claimsAndScopeOverrideDetails: {
				accessTokenGeneration: {
					scopesToSuppress: suppressed,
					...(claims.patient ? { claimsToAddOrOverride: claims } : {}),
				},
			},
		};
	} else {
		// floci (V1 event): replace the scope claim with the kept scopes in their bare form.
		const scope = kept.map((name) => normalizeScope(name, DEFAULT_RESOURCE_SERVER)).join(' ');
		event.response = { claimsOverrideDetails: { claimsToAddOrOverride: { scope, ...patientClaim(event) } } };
	}
	return event;
}
