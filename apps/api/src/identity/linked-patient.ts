import { eq } from 'drizzle-orm';
import type { AccessTokenVerifier, VerifiedAccessToken } from '@teleward/identity';
import type { Database } from '../infrastructure/persistence/database.js';
import { patientLinks } from '../infrastructure/persistence/schema.js';

const PATIENT_SCOPE_PREFIX = 'patient/';

/**
 * Fills `patientId` from the api's own `sub` to Patient link (`identity_patient_links`). A token never names its
 * Patient: no claim or user attribute is read, so a user cannot widen their own compartment. A patient token with no
 * link, or without a `sub`, gets no Patient and so no access (the routes fail closed).
 */
export function withLinkedPatient(verify: AccessTokenVerifier, db: Database): AccessTokenVerifier {
	return async (accessToken) => {
		const token: VerifiedAccessToken = await verify(accessToken);
		const { patientId: _ignored, ...unlinked } = token;
		if (!token.subject || ![...token.scopes].some((scope) => scope.startsWith(PATIENT_SCOPE_PREFIX))) return unlinked;
		const [link] = await db
			.select({ patientId: patientLinks.patientId })
			.from(patientLinks)
			.where(eq(patientLinks.subject, token.subject));
		return link ? { ...unlinked, patientId: link.patientId } : unlinked;
	};
}
