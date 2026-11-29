import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { AccessTokenVerifier, VerifiedAccessToken } from '../../infrastructure/identity/access-token.js';
import { sendProblem } from './problem.js';

/** Writes an error response; `sendProblem` (RFC 9457) by default, `sendOutcome` (FHIR) under /fhir. */
export type SendError = (res: Response, status: number, detail?: string) => void;

/**
 * Express middleware: 401 without a valid bearer access token, 403 when the token holds none of the SMART scopes.
 * The verified token is left in `res.locals.accessToken` for the handlers. Errors are problem+json unless the
 * caller passes another sender.
 */
export function requireScope(
	verify: AccessTokenVerifier,
	scopes: string | readonly string[],
	sendError: SendError = sendProblem,
): RequestHandler {
	const accepted = [scopes].flat();
	return async (req: Request, res: Response, next: NextFunction) => {
		const token = /^Bearer (\S+)$/i.exec(req.get('authorization') ?? '')?.[1];
		if (!token) {
			res.set('www-authenticate', 'Bearer');
			sendError(res, 401, 'A bearer access token is required.');
			return;
		}
		let accessToken: VerifiedAccessToken;
		try {
			accessToken = await verify(token);
		} catch {
			res.set('www-authenticate', 'Bearer error="invalid_token"');
			sendError(res, 401, 'The access token is invalid or expired.');
			return;
		}
		if (!accepted.some((scope) => accessToken.scopes.has(scope))) {
			res.set('www-authenticate', `Bearer error="insufficient_scope", scope="${accepted.join(' ')}"`);
			sendError(res, 403, `The access token lacks the ${accepted.join(' or ')} scope.`);
			return;
		}
		res.locals['accessToken'] = accessToken;
		next();
	};
}
