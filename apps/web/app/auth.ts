// Authorization-code flow with PKCE for the public SPA client (oauth4webapi does the protocol work).
// Tokens live in module memory only. Only the redirect round trip (PKCE verifier, state, nonce) touches
// sessionStorage, and the callback deletes that entry before it exchanges the code (docs/adr/0003).
import * as oauth from 'oauth4webapi';
import * as z from 'zod/mini';

const Env = z.object({
	VITE_COGNITO_ISSUER: z.url(),
	VITE_COGNITO_CLIENT_ID: z.string().check(z.minLength(1)),
	VITE_COGNITO_AUTHORIZATION_ENDPOINT: z.url(),
	VITE_COGNITO_TOKEN_ENDPOINT: z.url(),
	VITE_COGNITO_LOGOUT_ENDPOINT: z.url(),
});

const IdTokenClaims = z.object({
	'cognito:groups': z.array(z.enum(['doctor', 'nurse', 'patient'])).check(z.minLength(1)),
	email: z.optional(z.string()),
});

const PendingSignIn = z.object({ verifier: z.string(), state: z.string(), nonce: z.string() });

const PENDING_KEY = 'teleward.sign-in';
const SCOPE = 'openid email';

type Role = 'doctor' | 'nurse' | 'patient';

interface Session {
	role: Role;
	email: string | undefined;
	/** Bearer credential for the api. Never persisted. */
	accessToken: string;
}

let session: Session | undefined;

export const getSession = (): Session | undefined => session;

const env = () => z.parse(Env, import.meta.env);
const client = (): oauth.Client => ({ client_id: env().VITE_COGNITO_CLIENT_ID });
const redirectUri = () => `${window.location.origin}/auth/callback`;
// floci serves plain HTTP; a real Cognito issuer is HTTPS and keeps the library's default.
const insecure = () =>
	new URL(env().VITE_COGNITO_ISSUER).protocol === 'http:' ? { [oauth.allowInsecureRequests]: true } : {};

// Configured, not discovered: floci serves its OIDC discovery document without CORS headers, so a browser cannot read it.
function authorizationServer(): oauth.AuthorizationServer {
	const { VITE_COGNITO_ISSUER, VITE_COGNITO_AUTHORIZATION_ENDPOINT, VITE_COGNITO_TOKEN_ENDPOINT } = env();
	return {
		issuer: VITE_COGNITO_ISSUER,
		authorization_endpoint: VITE_COGNITO_AUTHORIZATION_ENDPOINT,
		token_endpoint: VITE_COGNITO_TOKEN_ENDPOINT,
	};
}

export async function signIn(): Promise<void> {
	const pending = {
		verifier: oauth.generateRandomCodeVerifier(),
		state: oauth.generateRandomState(),
		nonce: oauth.generateRandomNonce(),
	};
	sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));

	const url = new URL(env().VITE_COGNITO_AUTHORIZATION_ENDPOINT);
	url.search = new URLSearchParams({
		client_id: client().client_id,
		response_type: 'code',
		scope: SCOPE,
		redirect_uri: redirectUri(),
		state: pending.state,
		nonce: pending.nonce,
		code_challenge: await oauth.calculatePKCECodeChallenge(pending.verifier),
		code_challenge_method: 'S256',
	}).toString();
	window.location.assign(url);
}

/** Validates the authorization response at `callbackUrl`, exchanges the code and stores the session in memory. */
export async function completeSignIn(callbackUrl: URL): Promise<void> {
	const raw = sessionStorage.getItem(PENDING_KEY);
	sessionStorage.removeItem(PENDING_KEY);
	if (!raw) throw new Error('No sign-in is in progress.');
	const pending = z.parse(PendingSignIn, JSON.parse(raw));

	const as = authorizationServer();
	const params = oauth.validateAuthResponse(as, client(), callbackUrl, pending.state);
	const response = await oauth.authorizationCodeGrantRequest(
		as,
		client(),
		oauth.None(),
		params,
		redirectUri(),
		pending.verifier,
		insecure(),
	);
	const tokens = await oauth.processAuthorizationCodeResponse(as, client(), response, {
		expectedNonce: pending.nonce,
		requireIdToken: true,
	});
	const claims = z.parse(IdTokenClaims, oauth.getValidatedIdTokenClaims(tokens));
	session = { role: claims['cognito:groups'][0]!, email: claims.email, accessToken: tokens.access_token };
}

export function signOut(): void {
	session = undefined;
	const { VITE_COGNITO_LOGOUT_ENDPOINT, VITE_COGNITO_CLIENT_ID } = env();
	const url = new URL(VITE_COGNITO_LOGOUT_ENDPOINT);
	url.search = new URLSearchParams({
		client_id: VITE_COGNITO_CLIENT_ID,
		logout_uri: `${window.location.origin}/`,
	}).toString();
	window.location.assign(url);
}
