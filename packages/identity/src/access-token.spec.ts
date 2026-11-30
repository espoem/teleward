import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { createAccessTokenVerifier, type AccessTokenVerifier } from './access-token.js';

const issuer = 'http://localhost:4566/eu-north-1_test';
const clientId = 'spa-client';

let verify: AccessTokenVerifier;
let privateKey: CryptoKey;
let foreignKey: CryptoKey;

function sign(
	claims: Record<string, unknown> = {},
	{ key = privateKey, alg = 'RS256', expires = '1h', iss = issuer } = {},
) {
	return new SignJWT({ token_use: 'access', client_id: clientId, scope: 'openid user/*.read', ...claims })
		.setProtectedHeader({ alg, kid: 'k1' })
		.setIssuer(iss)
		.setIssuedAt()
		.setExpirationTime(expires)
		.sign(key);
}

beforeAll(async () => {
	const pair = await generateKeyPair('RS256');
	privateKey = pair.privateKey;
	foreignKey = (await generateKeyPair('RS256')).privateKey;
	const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
	verify = createAccessTokenVerifier({ issuer, clientId, getKey: createLocalJWKSet({ keys: [jwk] }) });
});

describe('createAccessTokenVerifier', () => {
	it('returns the SMART scopes of a valid token, with the resource-server prefix removed', async () => {
		const { scopes } = await verify(await sign({ scope: 'openid teleward/user/*.read teleward/launch' }));
		expect([...scopes].toSorted()).toEqual(['launch', 'openid', 'user/*.read']);
	});

	it('returns the subject of the token', async () => {
		const { subject } = await verify(await sign({ sub: 'c1f0a7de-0000-4000-8000-000000000001' }));
		expect(subject).toBe('c1f0a7de-0000-4000-8000-000000000001');
	});

	it('returns no subject when the token has none', async () => {
		expect((await verify(await sign())).subject).toBeUndefined();
	});

	it.each([
		['an empty subject', ''],
		['a subject with a newline', 'abc\ndef'],
		['a subject with a NUL', 'abc\x00'],
		['a subject with a C1 control', 'abc\x85'],
		['a subject with DEL', 'abc\x7f'],
		['a whitespace-only subject', '   '],
		['a subject over 128 characters', 'a'.repeat(129)],
		['a numeric subject', 7],
	])('rejects %s', async (_name, sub) => {
		await expect(verify(await sign({ sub }))).rejects.toThrow(/./);
	});

	it.each([
		['an expired token', () => sign({}, { expires: '-1m' })],
		['a token signed by another key', () => sign({}, { key: foreignKey })],
		['a token from another issuer', () => sign({}, { iss: 'http://localhost:4566/other' })],
		['an id token', () => sign({ token_use: 'id' })],
		['a token without token_use', () => sign({ token_use: undefined })],
		['a token for another client', () => sign({ client_id: 'other' })],
		['a token whose audience is another client', () => sign({ aud: 'other' })],
		['a token whose audience list lacks this client', () => sign({ aud: ['a', 'b'] })],
		['a token with a numeric scope', () => sign({ scope: 7 })],
	])('rejects %s', async (_name, makeToken) => {
		await expect(verify(await makeToken())).rejects.toThrow(/./);
	});

	it.each(['', 'abc', 'a.b.c', 'a.b', `${'a'.repeat(100)}.b.c`])('rejects the malformed token %j', async (token) => {
		await expect(verify(token)).rejects.toThrow(/./);
	});

	it('accepts a token whose audience names this client', async () => {
		await expect(verify(await sign({ aud: [clientId, 'other'] }))).resolves.toHaveProperty('scopes');
	});

	it('refuses an algorithm outside the allowlist even when a key would verify it', async () => {
		const hmacToken = await new SignJWT({ token_use: 'access', client_id: clientId, scope: 'user/*.read' })
			.setProtectedHeader({ alg: 'HS256', kid: 'k1' })
			.setIssuer(issuer)
			.setExpirationTime('1h')
			.sign(new TextEncoder().encode('a-shared-secret-that-is-long-enough-for-hs256'));
		await expect(verify(hmacToken)).rejects.toThrow(/./);
	});
});
