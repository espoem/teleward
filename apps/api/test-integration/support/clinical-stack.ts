import type { AddressInfo } from 'node:net';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import type pg from 'pg';
import { createAccessTokenVerifier } from '@teleward/identity';
import { createDatabasePool, runMigrations } from '../../src/infrastructure/persistence/database.js';
import { createApiServer, type ApiServerOptions } from '../../src/server.js';
import { createTestDatabase } from './database.js';

const issuer = 'http://localhost:4566/eu-north-1_test';
const clientId = 'spa-client';

export interface ClinicalStack {
	pool: pg.Pool;
	connectionUri: string;
	/** The api over HTTP, with real PostgreSQL behind it. */
	base: string;
	/** A signed access token carrying exactly these scopes and claims. */
	token(scope: string, claims?: Record<string, unknown>): Promise<string>;
	/** A token of a new login that the api's own link table maps to this Patient (which must exist). */
	patientToken(scope: string, patientId: string): Promise<string>;
	stop(): Promise<void>;
}

/** A database in the shared PostgreSQL 18.7, all migrations applied, and the api listening with a local signing key. */
export async function startClinicalStack(
	options: Pick<ApiServerOptions, 'development' | 'monitoring' | 'sse' | 'rateLimitPerMinute'> = {},
): Promise<ClinicalStack> {
	const database = await createTestDatabase('stack');
	const { connectionUri } = database;
	await runMigrations(connectionUri);
	const pool = createDatabasePool(connectionUri);

	const { publicKey, privateKey } = await generateKeyPair('RS256');
	const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
	const accessTokens = createAccessTokenVerifier({ issuer, clientId, getKey: createLocalJWKSet({ keys: [jwk] }) });
	const server = createApiServer({
		pool,
		accessTokens,
		rateLimitPerMinute: 1e5,
		...options,
	});
	// Open SSE streams hold `server.close` open: end them first, as the real shutdown does.
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

	return {
		pool,
		connectionUri,
		base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		token: (scope, claims = {}) => sign(privateKey, scope, claims),
		async patientToken(scope, patientId) {
			// One login per Patient: a second token for the same Patient is the same login.
			const { rows } = await pool.query<{ subject: string }>(
				`INSERT INTO identity_patient_links (subject, patient_id) VALUES ($1, $2)
				 ON CONFLICT (patient_id) DO UPDATE SET subject = identity_patient_links.subject RETURNING subject`,
				[crypto.randomUUID(), patientId],
			);
			return sign(privateKey, scope, { sub: rows[0]!.subject });
		},
		async stop() {
			const closed = new Promise<void>((resolve) => server.close(() => resolve()));
			server.endStreams();
			await closed;
			await pool.end();
			await database.drop();
		},
	};
}

function sign(key: CryptoKey, scope: string, claims: Record<string, unknown>): Promise<string> {
	return new SignJWT({
		token_use: 'access',
		client_id: clientId,
		scope,
		sub: crypto.randomUUID(),
		'cognito:groups': ['station-icu-1'],
		...claims,
	})
		.setProtectedHeader({ alg: 'RS256', kid: 'k1' })
		.setIssuer(issuer)
		.setIssuedAt()
		.setExpirationTime('1h')
		.sign(key);
}

/** Scope sets of the three roles, as the pre-token trigger grants them. */
export const CLINICIAN = 'openid user/*.read user/*.write launch fhirUser';
export const READ_ONLY_CLINICIAN = 'openid user/*.read launch fhirUser';
export const WRITE_ONLY = 'openid user/*.write';
export const PATIENT = 'openid patient/*.read launch fhirUser';

/** Scheduling scopes as the pre-token trigger grants them: a patient books for themself, a clinician works a Station. */
export const PATIENT_BOOKING = 'openid patient/*.read patient/Appointment.* launch fhirUser';
export const CLINICIAN_SCHEDULING = 'openid user/*.read user/*.write user/Appointment.* launch fhirUser';
