export { createDomainEvent, type DomainEvent } from './shared/domain-event.js';
export {
	DEFAULT_RESOURCE_SERVER,
	DEMO_PATIENT_ID,
	normalizeScope,
	OIDC_SCOPES,
	ROLE_SCOPES,
	ROLES,
	scopesOfClaim,
	SMART_SCOPES,
	type Role,
} from './identity/scopes.js';
export * from './scheduling/index.js';
