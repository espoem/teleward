import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { AccessTokenVerifier, VerifiedAccessToken } from '../../infrastructure/identity/access-token.js';
import { sendProblem } from './problem.js';

/**
 * Express middleware: 401 without a valid bearer access token, 403 when the token lacks the SMART scope.
 * Both answer RFC 9457 problem+json.
 */
export function requireScope(verify: AccessTokenVerifier, scope: string): RequestHandler {
	return async (req: Request, res: Response, next: NextFunction) => {
		const token = /^Bearer (\S+)$/i.exec(req.get('authorization') ?? '')?.[1];
		if (!token) {
			res.set('www-authenticate', 'Bearer');
			sendProblem(res, 401, 'A bearer access token is required.');
			return;
		}
		let accessToken: VerifiedAccessToken;
		try {
			accessToken = await verify(token);
		} catch {
			res.set('www-authenticate', 'Bearer error="invalid_token"');
			sendProblem(res, 401, 'The access token is invalid or expired.');
			return;
		}
		if (!accessToken.scopes.has(scope)) {
			res.set('www-authenticate', `Bearer error="insufficient_scope", scope="${scope}"`);
			sendProblem(res, 403, `The access token lacks the ${scope} scope.`);
			return;
		}
		next();
	};
}
