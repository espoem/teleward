import * as oauth from 'oauth4webapi';
import * as z from 'zod/mini';
import { DEFAULT_RESOURCE_SERVER, scopesOfClaim } from '../../../packages/domain/src/identity/scopes.ts';
import type { Account } from './env.ts';
import { loadEnv, remote } from './env.ts';
import { unusedTotpCode } from './totp.ts';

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
	/** True when the hosted login asks for a TOTP code (real Cognito with MFA required; floci never does). */
	asksForCode: boolean;
	/** The authorization code, present only when the password alone was enough. */
	code: string | undefined;
	status: number;
	/** Posts a TOTP code to the code form; the answer redirects to the callback with a code, or back to the form. */
	submitCode(totp: string): Promise<Response>;
	verifier: string;
}

const CSRF = /name="_csrf" value="([^"]+)"/;

/**
 * The classic hosted UI keeps the sign-in in cookies: the password post answers 302 to `/mfa`, which serves the code
 * form (`authentication_code`) only to a request that carries the cookies the earlier answers set. Probe of
 * 2026-12-11, docs/runbooks/identity.md.
 */
function cookieJar() {
	const cookies = new Map<string, string>();
	return {
		keep(response: Response) {
			for (const line of response.headers.getSetCookie()) {
				const pair = line.split(';')[0] ?? '';
				const eq = pair.indexOf('=');
				if (eq > 0) cookies.set(pair.slice(0, eq), pair.slice(eq + 1));
			}
			return response;
		},
		header: () => [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
	};
}

export async function afterPassword(
	account: Pick<Account, 'email' | 'password'>,
	scope: string,
): Promise<PasswordStep> {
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
	const jar = cookieJar();
	const get = async (url: URL | string) =>
		jar.keep(await fetch(url, { redirect: 'manual', headers: { cookie: jar.header() } }));
	const post = async (url: URL | string, fields: Record<string, string>) =>
		jar.keep(
			await fetch(url, {
				method: 'POST',
				redirect: 'manual',
				headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: jar.header() },
				body: new URLSearchParams(fields),
			}),
		);

	const loginUrl = `${LOGIN_ENDPOINT}?${new URLSearchParams(params)}`;
	const csrf = CSRF.exec(await (await get(loginUrl)).text())?.[1];
	if (!csrf) throw new Error('The hosted login form has no CSRF field.');
	const response = await post(loginUrl, { _csrf: csrf, username: account.email, password: account.password });
	const location = response.headers.get('location');
	const next = location ? new URL(location, LOGIN_ENDPOINT) : undefined;
	const code = next?.searchParams.get('code') ?? undefined;
	const login = new URL(LOGIN_ENDPOINT);
	const codeFormUrl = next && next.host === login.host && next.pathname.endsWith('/mfa') ? next : undefined;
	const page = codeFormUrl ? await (await get(codeFormUrl)).text() : '';
	const codeCsrf = CSRF.exec(page)?.[1] ?? '';
	const submitCode = async (totp: string) => {
		if (!codeFormUrl) throw new Error('The hosted login offered no code form.');
		return post(codeFormUrl, { _csrf: codeCsrf, authentication_code: totp });
	};
	return {
		asksForCode: /name="authentication_code"/.test(page),
		code,
		status: response.status,
		submitCode,
		verifier,
	};
}

/**
 * Runs the authorization-code flow with PKCE against the hosted login without the web app, so a test can
 * craft the `scope` parameter. Returns the access token. Real Cognito answers the password with a second-factor
 * form; floci never does. Against a deployed stack (`E2E_REMOTE=1`) the form must appear for an enrolled account,
 * so a pool that skipped MFA fails here instead of passing silently.
 */
export async function signInRequesting(
	account: Pick<Account, 'email' | 'password' | 'totpSecret'>,
	scope: string,
): Promise<string> {
	const step = await afterPassword(account, scope);
	let { code } = step;
	if (remote && account.totpSecret && !step.asksForCode)
		throw new Error('The hosted login did not ask for the TOTP code of an enrolled account (MFA is not required).');
	if (step.asksForCode && account.totpSecret) {
		const submitted = await step.submitCode(await unusedTotpCode(account.totpSecret));
		code = new URL(submitted.headers.get('location') ?? '/', LOGIN_ENDPOINT).searchParams.get('code') ?? undefined;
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
