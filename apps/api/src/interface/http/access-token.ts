import type { Response } from 'express';
import type { VerifiedAccessToken } from '@teleward/identity';

/** The SMART scopes that let a token read clinical records. */
export const READ_SCOPES = ['user/*.read', 'patient/*.read'] as const;
export const WRITE_SCOPE = 'user/*.write';

/** The token `requireScope` verified for this request. A missing token is a wiring bug, so it throws (500). */
export function accessTokenOf(res: Response): VerifiedAccessToken {
	const token: unknown = res.locals['accessToken'];
	if (typeof token !== 'object' || token === null || !('scopes' in token)) {
		throw new Error('route is not behind requireScope');
	}
	return token as VerifiedAccessToken;
}
