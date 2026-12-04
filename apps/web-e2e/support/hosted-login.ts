import * as oauth from 'oauth4webapi';
import * as z from 'zod/mini';
import { DEFAULT_RESOURCE_SERVER, scopesOfClaim } from '../../../packages/domain/src/identity/scopes.ts';
import type { Account } from './env.ts';
import { loadEnv } from './env.ts';
import { totpCode } from './totp.ts';

const { env } = loadEnv();
// The redirect URI must be one the app client lists; a deployed stack lists its own web origin.
const origin = process.env['E2E_WEB_ORIGIN'] ?? 'http://localhost:5173';
const redirectUri = `${origin}/auth/callback`;
const LOGIN_ENDPOINT = env.VITE_COGNITO_AUTHORIZATION_ENDPOINT.replace('/oauth2/authorize', '/login');

const AccessTokenPayload = z.object({ scope: z.string() });

/**
 * The scopes in an access token, in the SMART form the api checks. Real Cognito prefixes a custom scope with its
 * resource server and spells `user/*.read` as `teleward/user.*.read`; floci passes the plain name. The payload is read
 * without verifying the signature, which is enough for a test.
 */
export function scopesOf(accessToken: string): string[] {
	const payload = JSON.parse(Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString('utf8'));
	return [...scopesOfClaim(z.parse(AccessTokenPayload, payload).scope, DEFAULT_RESOURCE_SERVER)];
}

/**
 * Runs the authorization-code flow with PKCE against the hosted login without the web app, so a test can
 * craft the `scope` parameter. Returns the access token. When the hosted login answers the password with a
 * second-factor form (real Cognito does for clinicians; floci never does), it submits the TOTP code.
 */
export async function signInRequesting(
	account: Pick<Account, 'email' | 'password' | 'totpSecret'>,
	scope: string,
): Promise<string> {
	const verifier = oauth.generateRandomCodeVerifier();
	const params = {
		response_type: 'code',
		client_id: env.COGNITO_CLIENT_ID,
		redirect_uri: redirectUri,
		scope,
		state: oauth.generateRandomState(),
		code_challenge: await oauth.calculatePKCECodeChallenge(verifier),
		code_challenge_method: 'S256',
	};
	const form = await fetch(`${LOGIN_ENDPOINT}?${new URLSearchParams(params)}`, { redirect: 'manual' });
	const csrf = /name="_csrf" value="([^"]+)"/.exec(await form.text())?.[1];
	if (!csrf) throw new Error('The hosted login form has no CSRF field.');
	const cookie = form.headers.get('set-cookie')?.split(';')[0] ?? '';
	const post = (fields: Record<string, string>) =>
		fetch(LOGIN_ENDPOINT, {
			method: 'POST',
			redirect: 'manual',
			headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
			body: new URLSearchParams({ ...params, ...fields }),
		});
	let submitted = await post({ _csrf: csrf, username: account.email, password: account.password });
	if (submitted.status === 200 && account.totpSecret) {
		const prompt = await submitted.text();
		const promptCsrf = /name="_csrf" value="([^"]+)"/.exec(prompt)?.[1];
		if (promptCsrf && /name="code"/.test(prompt)) {
			submitted = await post({ _csrf: promptCsrf, code: totpCode(account.totpSecret) });
		}
	}
	const code = new URL(submitted.headers.get('location') ?? '').searchParams.get('code');
	if (!code) throw new Error(`The hosted login returned no code (status ${submitted.status}).`);
	const response = await fetch(env.VITE_COGNITO_TOKEN_ENDPOINT, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			grant_type: 'authorization_code',
			client_id: env.COGNITO_CLIENT_ID,
			code,
			redirect_uri: redirectUri,
			code_verifier: verifier,
		}),
	});
	const { access_token } = z.parse(z.object({ access_token: z.string().check(z.minLength(1)) }), await response.json());
	return access_token;
}
