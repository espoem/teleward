import type { Response } from 'express';
import type { Compartment } from '../../infrastructure/persistence/clinical-store.js';
import type { VerifiedAccessToken } from '@teleward/identity';

/** The SMART scopes that let a token read clinical records. */
export const READ_SCOPES = ['user/*.read', 'patient/*.read'] as const;
export const WRITE_SCOPE = 'user/*.write';

/**
 * `user/*.read` reads everything. `patient/*.read` reads only the Patient the api linked to the token's `sub`
 * (`withLinkedPatient`; no claim is read), and nothing when there is no link. Anything else has no compartment: the caller answers 403.
 */
export function compartmentOf(token: VerifiedAccessToken): Compartment | undefined {
	if (token.scopes.has('user/*.read')) return { kind: 'all' };
	if (token.scopes.has('patient/*.read') && token.patientId) return { kind: 'patient', patientId: token.patientId };
	return undefined;
}

/** The token `requireScope` verified for this request. A missing token is a wiring bug, so it throws (500). */
export function accessTokenOf(res: Response): VerifiedAccessToken {
	const token: unknown = res.locals['accessToken'];
	if (typeof token !== 'object' || token === null || !('scopes' in token)) {
		throw new Error('route is not behind requireScope');
	}
	return token as VerifiedAccessToken;
}
