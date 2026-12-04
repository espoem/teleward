import * as oauth from 'oauth4webapi';
import * as z from 'zod/mini';
import { DEFAULT_RESOURCE_SERVER, scopesOfClaim } from '../../../packages/domain/src/identity/scopes.ts';
import type { Account } from './env.ts';
import { loadEnv, remote } from './env.ts';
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

/** What the hosted login answered to a correct username and password, before any second factor. */
export interface PasswordStep {
	/** True when the page that followed asks for a TOTP code (real Cognito with MFA required; floci never does). */
	asksForCode: boolean;
	/** The authorization code, present only when the password alone was enough. */
	code: string | undefined;
	status: number;
	/** The HTML the password post answered with (empty for a redirect). */
	page: string;
	submit(fields: Record<string, string>): Promise<Response>;
	verifier: string;
}

async function passwordStep(account: Pick<Account, 'email' | 'password'>, scope: string): Promise<PasswordStep> {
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
	const submit = (fields: Record<string, string>) =>
		fetch(LOGIN_ENDPOINT, {
			method: 'POST',
			redirect: 'manual',
			headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
			body: new URLSearchParams({ ...params, ...fields }),
		});
	const response = await submit({ _csrf: csrf, username: account.email, password: account.password });
	const location = response.headers.get('location');
	const code = location ? (new URL(location).searchParams.get('code') ?? undefined) : undefined;
	const page = response.status === 200 ? await response.text() : '';
	return { asksForCode: /name="code"/.test(page), code, status: response.status, page, submit, verifier };
}

/** The password step alone, for a test that asserts the hosted login does not hand out a code without the second factor. */
export const afterPassword = passwordStep;

/**
 * Runs the authorization-code flow with PKCE against the hosted login without the web app, so a test can
 * craft the `scope` parameter. Returns the access token. Real Cognito answers the password with a second-factor
 * form; floci never does. Against a deployed stack (`E2E_REMOTE=1`) the form must appear for an enrolled account,
 * so a pool that skipped MFA fails here instead of passing silently (gap G-06).
 */
export async function signInRequesting(
	account: Pick<Account, 'email' | 'password' | 'totpSecret'>,
	scope: string,
): Promise<string> {
	const step = await passwordStep(account, scope);
	let { code } = step;
	if (remote && account.totpSecret && !step.asksForCode)
		throw new Error('The hosted login did not ask for the TOTP code of an enrolled account (MFA is not required).');
	if (step.asksForCode && account.totpSecret) {
		const promptCsrf = /name="_csrf" value="([^"]+)"/.exec(step.page)?.[1];
		if (!promptCsrf) throw new Error('The hosted login code form has no CSRF field.');
		const submitted = await step.submit({ _csrf: promptCsrf, code: totpCode(account.totpSecret) });
		code = new URL(submitted.headers.get('location') ?? '').searchParams.get('code') ?? undefined;
	}
	if (!code) throw new Error(`The hosted login returned no code (status ${step.status}).`);
	const response = await fetch(env.VITE_COGNITO_TOKEN_ENDPOINT, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			grant_type: 'authorization_code',
			client_id: env.COGNITO_CLIENT_ID,
			code,
			redirect_uri: redirectUri,
			code_verifier: step.verifier,
		}),
	});
	const { access_token } = z.parse(z.object({ access_token: z.string().check(z.minLength(1)) }), await response.json());
	return access_token;
}

/** The raw `scope` claim of an access token, as Cognito issued it (`teleward/user.*.read` on a real pool). */
export function rawScopeClaim(accessToken: string): string {
	const payload = JSON.parse(Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString('utf8'));
	return z.parse(AccessTokenPayload, payload).scope;
}
