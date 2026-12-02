import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { DEFAULT_RESOURCE_SERVER, scopesOfClaim } from '@teleward/domain';
import * as z from 'zod/mini';

/** Environment the api needs to verify Cognito access tokens. */
const AuthEnv = z.object({
	COGNITO_ISSUER: z.url(),
	COGNITO_CLIENT_ID: z.string().check(z.minLength(1)),
	/** Prefix Cognito puts on custom scopes (`teleward/user/*.read`); the api matches the bare SMART name. */
	COGNITO_RESOURCE_SERVER: z.prefault(z.string().check(z.minLength(1)), DEFAULT_RESOURCE_SERVER),
});

/** Claims of a Cognito access token (`token_use=access`) that the api relies on. */
const AccessTokenClaims = z.object({
	token_use: z.literal('access'),
	client_id: z.string(),
	// Cognito access tokens normally carry no `aud`; when one is present it must name this client too.
	aud: z.optional(z.union([z.string(), z.array(z.string())])),
	scope: z.optional(z.string()),
	// Cognito's stable user id. It names who acknowledged an Alert, so it must be a printable id of sane length.
	sub: z.optional(z.string().check(z.minLength(1), z.maxLength(128), z.regex(/^[\x21-\x7e]+$/))),
	// Cognito lists the user's groups in the access token. Station membership is the groups named `station-<slug>`.
	'cognito:groups': z.optional(z.array(z.string().check(z.maxLength(128))).check(z.maxLength(100))),
	// SMART launch context: the one Patient a patient/*.read token may read. The pre-token trigger sets it.
	patient: z.optional(z.uuid()),
});

export interface VerifiedAccessToken {
	/** SMART on FHIR scopes granted to the token, for example `user/*.read`. */
	scopes: ReadonlySet<string>;
	/** The Patient a `patient/*` token is limited to; absent when the identity provider linked none. */
	patientId?: string;
	/** The Stations the user may read and acknowledge (Cognito groups `station-<slug>`); empty grants none. */
	stations: ReadonlySet<string>;
	/** The user the token was issued to (`sub`); absent when the identity provider sent none. */
	subject?: string;
}

/** Prefix of the Cognito group that makes a user a member of a Station. */
export const STATION_GROUP_PREFIX = 'station-';
const STATION_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** The Station slugs named by `station-<slug>` groups. A group with an invalid slug names no Station. */
export function stationsOfGroups(groups: readonly string[]): ReadonlySet<string> {
	const stations = new Set<string>();
	for (const group of groups) {
		if (!group.startsWith(STATION_GROUP_PREFIX)) continue;
		const slug = group.slice(STATION_GROUP_PREFIX.length);
		if (STATION_SLUG.test(slug)) stations.add(slug);
	}
	return stations;
}

export type AccessTokenVerifier = (token: string) => Promise<VerifiedAccessToken>;

interface AccessTokenVerifierOptions {
	issuer: string;
	/** The app client the token was issued to; Cognito access tokens carry it as `client_id`, not `aud`. */
	clientId: string;
	/** Resolves the signing key; the JWKS of the pool in production, a local key set in tests. */
	getKey: JWTVerifyGetKey;
	/** Resource server identifier whose prefix is stripped from scopes. Defaults to `teleward`. */
	resourceServer?: string;
}

/** Rejects (throws) unless the token is a valid, unexpired RS256 access token of this pool and client. */
export function createAccessTokenVerifier(options: AccessTokenVerifierOptions): AccessTokenVerifier {
	return async (token) => {
		const { payload } = await jwtVerify(token, options.getKey, {
			issuer: options.issuer,
			algorithms: ['RS256'],
			clockTolerance: '5s',
		});
		const claims = z.parse(AccessTokenClaims, payload);
		if (claims.client_id !== options.clientId) throw new Error('access token was issued to another client');
		if (claims.aud !== undefined && ![claims.aud].flat().includes(options.clientId)) {
			throw new Error('access token audience is another client');
		}
		return {
			scopes: scopesOfClaim(claims.scope ?? '', options.resourceServer ?? DEFAULT_RESOURCE_SERVER),
			stations: stationsOfGroups(claims['cognito:groups'] ?? []),
			...(claims.patient ? { patientId: claims.patient } : {}),
			...(claims.sub ? { subject: claims.sub } : {}),
		};
	};
}

/** Builds the verifier from `COGNITO_ISSUER` and `COGNITO_CLIENT_ID`, fetching the pool's JWKS lazily. */
export function createAccessTokenVerifierFromEnv(env: NodeJS.ProcessEnv = process.env): AccessTokenVerifier {
	const {
		COGNITO_ISSUER: issuer,
		COGNITO_CLIENT_ID: clientId,
		COGNITO_RESOURCE_SERVER: resourceServer,
	} = z.parse(AuthEnv, env);
	return createAccessTokenVerifier({
		issuer,
		clientId,
		resourceServer,
		getKey: createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`)),
	});
}
