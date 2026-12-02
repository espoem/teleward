import type { AddressInfo } from 'node:net';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import type pg from 'pg';
import { createAccessTokenVerifier } from '@teleward/identity';
import { createApiServer } from '../../server.js';

const issuer = 'http://localhost:4566/eu-north-1_test';
const clientId = 'spa-client';
const pool = { query: async () => ({ rows: [] }) } as unknown as pg.Pool;

async function signingKey() {
	const { publicKey, privateKey } = await generateKeyPair('RS256');
	return { privateKey, jwk: { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' } };
}

describe('SMART scope enforcement on /fhir', () => {
	let base: string;
	let close: () => Promise<void>;
	let privateKey: CryptoKey;

	function token(
		claims: Record<string, unknown> = {},
		options: { issuer?: string; expires?: string; key?: CryptoKey } = {},
	) {
		return new SignJWT({ token_use: 'access', client_id: clientId, scope: 'openid user/*.read', ...claims })
			.setProtectedHeader({ alg: 'RS256', kid: 'k1' })
			.setIssuer(options.issuer ?? issuer)
			.setIssuedAt()
			.setExpirationTime(options.expires ?? '1h')
			.sign(options.key ?? privateKey);
	}

	const get = (authorization?: string) =>
		fetch(`${base}/fhir/metadata`, { headers: authorization ? { authorization } : {} });

	beforeAll(async () => {
		const key = await signingKey();
		privateKey = key.privateKey;
		const accessTokens = createAccessTokenVerifier({
			issuer,
			clientId,
			getKey: createLocalJWKSet({ keys: [key.jwk] }),
		});
		const server = createApiServer({ pool, accessTokens });
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		close = () => new Promise<void>((resolve) => server.close(() => resolve()));
	});

	afterAll(() => close());

	it('returns the CapabilityStatement for a token with a read scope', async () => {
		const response = await get(`Bearer ${await token()}`);
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toContain('application/fhir+json');
		expect(await response.json()).toMatchObject({ resourceType: 'CapabilityStatement', fhirVersion: '4.0.1' });
	});

	it('accepts the patient read scope too, because the compartment check comes after it', async () => {
		expect((await get(`Bearer ${await token({ scope: 'openid patient/*.read' })}`)).status).toBe(200);
	});

	it('answers 403 OperationOutcome naming the scopes when the token lacks them', async () => {
		const response = await get(`Bearer ${await token({ scope: 'openid user/*.write launch' })}`);
		expect(response.status).toBe(403);
		expect(response.headers.get('content-type')).toContain('application/fhir+json');
		expect(response.headers.get('www-authenticate')).toContain('insufficient_scope');
		expect(await response.json()).toEqual({
			resourceType: 'OperationOutcome',
			issue: [
				{
					severity: 'error',
					code: 'forbidden',
					diagnostics: 'The access token lacks the user/*.read or patient/*.read scope.',
				},
			],
		});
	});

	it('answers 401 OperationOutcome without a token', async () => {
		const response = await get();
		expect(response.status).toBe(401);
		expect(response.headers.get('content-type')).toContain('application/fhir+json');
		expect(response.headers.get('www-authenticate')).toBe('Bearer');
		expect(await response.json()).toMatchObject({ resourceType: 'OperationOutcome', issue: [{ code: 'login' }] });
	});

	it('answers an unknown /fhir path with an OperationOutcome, not a problem document', async () => {
		const response = await fetch(`${base}/fhir/Nothing`, { headers: { authorization: `Bearer ${await token()}` } });
		expect(response.status).toBe(404);
		expect(response.headers.get('content-type')).toContain('application/fhir+json');
	});

	it('accepts the resource server prefix Cognito puts on custom scopes', async () => {
		expect((await get(`Bearer ${await token({ scope: 'openid teleward/user/*.read teleward/launch' })}`)).status).toBe(
			200,
		);
	});

	it('rejects a scope with a foreign prefix', async () => {
		expect((await get(`Bearer ${await token({ scope: 'openid other/user/*.read' })}`)).status).toBe(403);
	});

	it('rejects whitespace variants of a scope instead of normalising them', async () => {
		for (const scope of ['user/*.read\t', 'user/*.read\n', ' user/*.read\u00a0', 'User/*.read']) {
			expect((await get(`Bearer ${await token({ scope })}`)).status).toBe(403);
		}
	});

	it('answers 401 for a malformed token', async () => {
		expect((await get('Bearer not-a-jwt')).status).toBe(401);
	});

	it('answers 401 for an expired token', async () => {
		expect((await get(`Bearer ${await token({}, { expires: '-1m' })}`)).status).toBe(401);
	});

	it('answers 401 for a token of another issuer', async () => {
		expect((await get(`Bearer ${await token({}, { issuer: 'http://evil.example/pool' })}`)).status).toBe(401);
	});

	it('answers 401 for a token signed with an unknown key', async () => {
		const other = await signingKey();
		expect((await get(`Bearer ${await token({}, { key: other.privateKey })}`)).status).toBe(401);
	});

	it('answers 401 for a token issued to another app client', async () => {
		expect((await get(`Bearer ${await token({ client_id: 'other-client' })}`)).status).toBe(401);
	});

	it('answers 401 for a token whose audience names another client', async () => {
		expect((await get(`Bearer ${await token({ aud: 'other-client' })}`)).status).toBe(401);
	});

	it('accepts a token whose audience is this client', async () => {
		expect((await get(`Bearer ${await token({ aud: clientId })}`)).status).toBe(200);
	});

	it('tolerates a few seconds of clock skew on expiry', async () => {
		expect((await get(`Bearer ${await token({}, { expires: '-2s' })}`)).status).toBe(200);
	});

	it('answers 401 for an ID token used as an access token', async () => {
		expect((await get(`Bearer ${await token({ token_use: 'id' })}`)).status).toBe(401);
	});
});

describe('rate limit on /fhir and /graphql', () => {
	it('answers 429 with a RateLimit header after the limit, and leaves /health alone', async () => {
		const server = createApiServer({
			pool,
			accessTokens: async () => ({ scopes: new Set(['user/*.read']), stations: new Set<string>() }),
			rateLimitPerMinute: 2,
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		try {
			const get = () => fetch(`${base}/fhir/metadata`, { headers: { authorization: 'Bearer t' } });
			expect((await get()).status).toBe(200);
			expect((await get()).status).toBe(200);
			const limited = await get();
			expect(limited.status).toBe(429);
			expect(limited.headers.get('content-type')).toContain('application/fhir+json');
			expect(limited.headers.get('ratelimit')).toBeTruthy();
			expect(await limited.json()).toMatchObject({ resourceType: 'OperationOutcome', issue: [{ code: 'throttled' }] });
			for (let i = 0; i < 5; i++) expect((await fetch(`${base}/health`)).status).toBe(200);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});

	it('counts invalid-token requests, so a flood of bad tokens still gets 429', async () => {
		const server = createApiServer({
			pool,
			accessTokens: async () => {
				throw new Error('invalid token');
			},
			rateLimitPerMinute: 2,
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		try {
			const get = () => fetch(`${base}/fhir/metadata`, { headers: { authorization: 'Bearer bad' } });
			expect((await get()).status).toBe(401);
			expect((await get()).status).toBe(401);
			const limited = await get();
			expect(limited.status).toBe(429);
			expect(limited.headers.get('content-type')).toContain('application/fhir+json');
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});

async function withServer(options: Parameters<typeof createApiServer>[0], run: (base: string) => Promise<void>) {
	const server = createApiServer(options);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	try {
		await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
}
const graphqlQuery = (base: string, authorization?: string) =>
	fetch(`${base}/graphql`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) },
		body: JSON.stringify({ query: '{ patients(first: 1) { totalCount } }' }),
	});

const rejectEveryToken = async (): Promise<never> => {
	throw new Error('invalid token');
};

describe('/graphql sits behind the same gates as /fhir', () => {
	it('answers 401 problem+json without a token, instead of the patients of everyone', async () => {
		await withServer(
			{ pool, accessTokens: async () => ({ scopes: new Set(['user/*.read']), stations: new Set<string>() }) },
			async (base) => {
				const response = await graphqlQuery(base);
				expect(response.status).toBe(401);
				expect(response.headers.get('content-type')).toContain('application/problem+json');
			},
		);
	});

	it('answers 403 for a token with no clinical scope, but lets user/*.write through to its own mutation', async () => {
		await withServer(
			{ pool, accessTokens: async () => ({ scopes: new Set(['openid']), stations: new Set<string>() }) },
			async (base) => {
				expect((await graphqlQuery(base, 'Bearer t')).status).toBe(403);
			},
		);
		await withServer(
			{
				pool,
				accessTokens: async () => ({ scopes: new Set(['user/*.write']), stations: new Set<string>() }),
				// Development mode runs the raw query; otherwise only persisted operations execute and nothing reaches the resolver.
				development: true,
			},
			async (base) => {
				// Past the gate; the patients resolver then refuses with a GraphQL error and returns no data.
				const response = await graphqlQuery(base, 'Bearer t');
				expect(response.status).not.toBe(403);
				const body = (await response.json()) as { data?: unknown; errors?: { extensions?: { code?: string } }[] };
				expect(body.data ?? null).toBeNull();
				expect(body.errors).toHaveLength(1);
				expect(body.errors![0]!.extensions?.code).toBe('FORBIDDEN');
			},
		);
	});

	it('limits the rate before it checks the token', async () => {
		await withServer({ pool, accessTokens: rejectEveryToken, rateLimitPerMinute: 2 }, async (base) => {
			expect((await graphqlQuery(base, 'Bearer bad')).status).toBe(401);
			expect((await graphqlQuery(base, 'Bearer bad')).status).toBe(401);
			const limited = await graphqlQuery(base, 'Bearer bad');
			expect(limited.status).toBe(429);
			expect(limited.headers.get('content-type')).toContain('application/problem+json');
		});
	});

	it('mounts neither /fhir nor /graphql without a token verifier (fail closed)', async () => {
		await withServer({ pool }, async (base) => {
			expect((await graphqlQuery(base)).status).toBe(404);
			expect((await fetch(`${base}/fhir/Patient`)).status).toBe(404);
		});
	});
});
