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

const Role = z.enum(['doctor', 'nurse', 'patient']);

const IdTokenClaims = z.object({
	// Other groups (Station membership, `station-<slug>`) sit next to the role group, so only the role groups count.
	'cognito:groups': z.array(z.string().check(z.maxLength(128))).check(z.maxLength(100)),
	email: z.optional(z.string()),
});

const PendingSignIn = z.object({ verifier: z.string(), state: z.string(), nonce: z.string() });

const PENDING_KEY = 'teleward.sign-in';
// The SMART scopes are requested explicitly; the pre-token-generation trigger drops those the user's role lacks.
const SCOPE = [
	'openid',
	'email',
	...[
		'patient/*.read',
		'patient/Appointment.*',
		'user/*.read',
		'user/*.write',
		'user/Appointment.*',
		'launch',
		'fhirUser',
		// Real Cognito rejects "/" in a scope name, so the request carries the dotted form (`teleward/user.*.read`);
		// the api and the trigger map it back with `normalizeScope` in @teleward/domain.
	].map((scope) => `teleward/${scope.replaceAll('/', '.')}`),
].join(' ');

export type Role = 'doctor' | 'nurse' | 'patient';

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

export interface SignInOptions {
	/** Optional OIDC login_hint (used by local-dev quick sign-in presets; never carries credentials). */
	loginHint?: string;
}

export async function signIn(options?: SignInOptions): Promise<void> {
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
		...(options?.loginHint ? { login_hint: options.loginHint } : {}),
	}).toString();
	window.location.assign(url);
}

/**
 * Validates the authorization response at `callbackUrl`, exchanges the code and stores the session in memory.
 * The pending sign-in is deleted on every outcome, so it never outlives the callback.
 *
 * The ID token is not signature-checked: OpenID Connect Core 3.1.3.7 lets a client rely on TLS to the token
 * endpoint for a token received straight from it. The token only picks the role the shell displays; the api
 * authorizes with the access token, whose signature it verifies against the JWKS.
 */
export async function completeSignIn(callbackUrl: URL): Promise<void> {
	const raw = sessionStorage.getItem(PENDING_KEY);
	try {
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
		const roles = claims['cognito:groups'].flatMap((group) => {
			const role = Role.safeParse(group);
			return role.success ? [role.data] : [];
		});
		// Exactly one role group: a user in several role groups has no single role to show, so sign-in fails.
		if (roles.length !== 1) throw new Error('The ID token does not name exactly one role group.');
		session = { role: roles[0]!, email: claims.email, accessToken: tokens.access_token };
	} finally {
		sessionStorage.removeItem(PENDING_KEY);
	}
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
